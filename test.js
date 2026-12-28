const puppeteer = require('puppeteer');
const assert = require('assert');
const path = require('path');
const os = require('os');
const fs = require('fs');

const extensionPath = path.resolve(__dirname, 'build');
let optionsPage = null;
let browser = null;
let extensionId = null;
let tmpDir;

describe('Test: Once', function () {
  this.timeout(30000);
  before(async function () {
    await boot();
  });

  describe('Options page', function () {
    it('shows the heading', async function () {
      const heading = await optionsPage.$eval(
        'h1',
        (element) => element.textContent
      );
      assert.equal(heading, 'Once');
    });
    it('shows the subtitle', async function () {
      const subtitle = await optionsPage.$eval(
        'h2',
        (element) => element.textContent
      );
      assert.equal(subtitle, 'Which websites waste your time?');
    });
    it('shows the multi-select', async function () {
      const select = await optionsPage.$('.multi-select');
      assert.ok(select);
    });
  });

  describe('Core functionality', function () {
    it('adds Hacker News to blocklist via the options page', async function () {
      // Click the react-select input to open the dropdown
      await optionsPage.click('.multi-select input');
      // Type to filter for Hacker News
      await optionsPage.type('.multi-select input', 'Hacker');
      // Wait for the option to appear and click it
      await optionsPage.waitForSelector('[class*="-option"]', {
        timeout: 3000,
      });
      await optionsPage.click('[class*="-option"]');
      // Close the dropdown (stays open with closeMenuOnSelect={false})
      await optionsPage.keyboard.press('Escape');
      // Verify Hacker News was selected (auto-saved)
      const selectedText = await optionsPage.$eval(
        '[class*="-multiValue"]',
        (el) => el.textContent
      );
      assert.ok(selectedText.includes('Hacker News'));
    });
    it('shows onboarding on first visit to blocked site', async function () {
      const hn = await browser.newPage();
      await hn.goto('https://news.ycombinator.com/', {
        waitUntil: 'domcontentloaded',
      });
      await hn.waitForSelector('#onceContent', { timeout: 5000 });
      const onboardingText = await hn.$eval(
        '#onceContent p',
        (element) => element.textContent
      );
      assert.ok(
        onboardingText.includes('Once'),
        'Onboarding banner should mention Once'
      );
      assert.ok(
        onboardingText.includes('Hacker News'),
        'Onboarding banner should mention the website name'
      );
      // Close tab — triggers onRemoved which records the visit timestamp
      await hn.close();
    });
    it('blocks the site on subsequent visit', async function () {
      // Wait for the background's onRemoved handler to store the visit timestamp
      await new Promise((r) => setTimeout(r, 1000));

      const hn = await browser.newPage();
      await hn.goto('https://news.ycombinator.com/', {
        waitUntil: 'load',
      });

      await hn.waitForSelector('#onceButton', { timeout: 10000 });
      const buttonText = await hn.$eval(
        '#onceButton',
        (element) => element.textContent
      );
      assert.equal(buttonText, 'Close tab');
      await hn.close();
    });
  });

  describe('Aggressive mode', function () {
    it('shows the toggle defaulting to off', async function () {
      const toggleExists = await optionsPage.$('.toggle-switch');
      assert.ok(toggleExists, 'Toggle switch should exist on options page');
      const isActive = await optionsPage.$eval('.toggle-switch', (el) =>
        el.classList.contains('active')
      );
      assert.equal(isActive, false, 'Toggle should default to off');
    });

    it('adds Techmeme to blocklist', async function () {
      await optionsPage.click('.multi-select input');
      await optionsPage.type('.multi-select input', 'Techmeme');
      await optionsPage.waitForSelector('[class*="-option"]', {
        timeout: 3000,
      });
      await optionsPage.click('[class*="-option"]');
      await optionsPage.keyboard.press('Escape');
    });

    it('enables aggressive mode via toggle click', async function () {
      await optionsPage.bringToFront();
      await optionsPage.click('.toggle-switch');
      await optionsPage.waitForSelector('.toggle-switch[aria-checked="true"]', {
        timeout: 5000,
      });
      await optionsPage.waitForFunction(
        async () => {
          const { onceAggressiveMode } = await chrome.storage.local.get('onceAggressiveMode');
          return onceAggressiveMode === true;
        },
        { polling: 50, timeout: 5000 }
      );
    });

    it('shows aggressive onboarding on first visit to Hacker News', async function () {
      // Clear any existing timestamps so this counts as a fresh visit
      const sw = await getServiceWorker();
      await sw.evaluate(() =>
        chrome.storage.local.remove([
          'Hacker News',
          'Techmeme',
          'onceGlobalTimestamp',
          'onceGlobalTriggerSite',
        ])
      );

      const hn = await browser.newPage();
      await hn.goto('https://news.ycombinator.com/', {
        waitUntil: 'domcontentloaded',
      });
      await hn.waitForSelector('#onceContent', { timeout: 5000 });
      const onboardingText = await hn.$eval(
        '#onceContent p',
        (el) => el.textContent
      );
      assert.ok(
        onboardingText.includes('all blocked websites'),
        'Aggressive onboarding should mention all blocked websites'
      );
      assert.ok(
        onboardingText.includes('timer has started'),
        'Aggressive onboarding should say timer has started'
      );
      await hn.close();
    });

    it('blocks a different site (Techmeme) after visiting Hacker News', async function () {
      // Wait for the background's onRemoved handler to store the visit timestamp
      await new Promise((r) => setTimeout(r, 1000));

      const tm = await browser.newPage();
      await tm.goto('https://techmeme.com/', {
        waitUntil: 'load',
      });

      await tm.waitForSelector('#onceButton', { timeout: 10000 });
      const buttonText = await tm.$eval(
        '#onceButton',
        (el) => el.textContent
      );
      assert.equal(buttonText, 'Close tab');
      await tm.close();
    });
  });

  describe('Blocklist edits', function () {
    const hackerNews = 'https://news.ycombinator.com/';
    const techmeme = 'https://techmeme.com/';
    const x = 'https://x.com/';
    const reddit = 'https://www.reddit.com/';
    const timerKeys = ['Hacker News', 'Techmeme', 'X', 'Reddit'];
    let visitTime;

    beforeEach(async function () {
      visitTime = Date.now() - 5 * 60 * 1000;
      await optionsPage.bringToFront();
      await optionsPage.evaluate(async (urls, visitTime) => {
        await chrome.storage.local.remove(['X', 'Reddit']);
        await chrome.storage.local.set({
          onceBlockedWebsites: JSON.stringify(urls),
          onceAggressiveMode: false,
          'Hacker News': visitTime,
          Techmeme: visitTime,
        });
      }, [hackerNews, techmeme], visitTime);
      await optionsPage.reload({ waitUntil: 'domcontentloaded' });
      await optionsPage.waitForSelector('[aria-label="Remove Hacker News"]');
    });

    it('preserves active timers when another site is added', async function () {
      await selectWebsite('Instagram');
      await waitForBlocklist([hackerNews, techmeme, 'https://www.instagram.com/']);

      const tab = await openTestPage(hackerNews);
      try {
        const overlay = await tab.waitForSelector('#onceButton', {
          timeout: 5000,
        });
        assert.equal(
          await overlay.evaluate((button) => button.textContent),
          'Close tab'
        );
        assert.deepStrictEqual(await readTimers(timerKeys), {
          'Hacker News': visitTime,
          Techmeme: visitTime,
        });
      } finally {
        await tab.close();
      }
    });

    it('clears only the removed site timer and treats re-adding it as a fresh visit', async function () {
      await optionsPage.click('[aria-label="Remove Hacker News"]');
      await waitForBlocklist([techmeme]);
      await optionsPage.waitForFunction(async () => {
        const stored = await chrome.storage.local.get('Hacker News');
        return !Object.hasOwn(stored, 'Hacker News');
      }, { polling: 50, timeout: 5000 });
      assert.deepStrictEqual(await readTimers(timerKeys), { Techmeme: visitTime });

      await selectWebsite('Hacker News');
      await waitForBlocklist([techmeme, hackerNews]);
      const tab = await openTestPage(hackerNews);
      try {
        const banner = await tab.waitForSelector('#onceContent p', {
          timeout: 5000,
        });
        assert.match(
          await banner.evaluate((text) => text.textContent),
          /Hacker News/
        );
        assert.equal(
          await tab.$eval('#onceButton', (button) => button.textContent),
          'OK'
        );
      } finally {
        await tab.close();
      }
      await optionsPage.waitForFunction(async () => {
        const stored = await chrome.storage.local.get('Hacker News');
        return typeof stored['Hacker News'] === 'number';
      }, { polling: 50, timeout: 5000 });
    });

    it('preserves alternate URLs across edits and clears them when their sites are removed', async function () {
      await selectWebsite('X');
      await selectWebsite('Reddit');
      const xUrls = [x, 'https://x.com/home'];
      const redditUrls = [reddit, 'https://old.reddit.com/'];
      await waitForBlocklist([hackerNews, techmeme, ...xUrls, ...redditUrls]);
      await optionsPage.evaluate((visitTime) => chrome.storage.local.set({
        X: visitTime,
        Reddit: visitTime,
      }), visitTime);

      await optionsPage.reload({ waitUntil: 'domcontentloaded' });
      await optionsPage.waitForSelector('[aria-label="Remove X"]');
      await optionsPage.click('[aria-label="Remove Reddit"]');
      await waitForBlocklist([hackerNews, techmeme, ...xUrls]);
      await optionsPage.waitForFunction(async () => {
        const stored = await chrome.storage.local.get('Reddit');
        return !Object.hasOwn(stored, 'Reddit');
      });
      assert.deepStrictEqual(await readTimers(timerKeys), {
        'Hacker News': visitTime,
        Techmeme: visitTime,
        X: visitTime,
      });

      await optionsPage.click('.website-select__clear-indicator');
      await waitForBlocklist([]);
      await optionsPage.waitForFunction(async (keys) => {
        return Object.keys(await chrome.storage.local.get(keys)).length === 0;
      }, {}, timerKeys);
    });

    async function selectWebsite(label) {
      await optionsPage.locator('.multi-select input').fill(label);
      const option = await optionsPage.waitForFunction((label) =>
        Array.from(document.querySelectorAll('[role="option"]')).find(
          (option) => option.textContent === label
        ), { polling: 50, timeout: 5000 }, label);
      await option.asElement().click();
      await optionsPage.keyboard.press('Escape');
    }

    async function waitForBlocklist(urls) {
      await optionsPage.waitForFunction(async (urls) => {
        const { onceBlockedWebsites } = await chrome.storage.local.get('onceBlockedWebsites');
        const stored = JSON.parse(onceBlockedWebsites || '[]').sort();
        return JSON.stringify(stored) === JSON.stringify(urls.sort());
      }, { polling: 50, timeout: 5000 }, urls);
    }

    async function readTimers(keys) {
      return optionsPage.evaluate((keys) => chrome.storage.local.get(keys), keys);
    }
  });

  describe('Tab tracking privacy', function () {
    const hackerNews = 'https://news.ycombinator.com/';
    const selectedPage = hackerNews + 'demo?private=sample#fragment';
    const unrelatedPage = 'https://example.test/demo?private=sample#fragment';
    const techmeme = 'https://techmeme.com/';
    const legacyUrls = { 999999: 'https://legacy.example.test/path' };

    beforeEach(async function () {
      await optionsPage.evaluate(async (hackerNews, legacyUrls) => {
        await chrome.storage.local.remove(['Hacker News', 'Example']);
        await chrome.storage.local.set({
          onceBlockedWebsites: JSON.stringify([hackerNews]),
          onceAggressiveMode: false,
          newUrls: legacyUrls,
        });
      }, hackerNews, legacyUrls);
    });

    it('stores just a selected hostname in session storage and forgets it on navigation away', async function () {
      const tab = await openTestPage(selectedPage);
      await waitForTrackedHosts(['news.ycombinator.com']);
      await tab.goto(unrelatedPage);
      await waitForTrackedHosts([]);
      await tab.close();

      // A subsequent selected update ensures earlier tab events have finished.
      const selectedTab = await openTestPage(hackerNews + '?private=sample#fragment');
      await selectedTab.waitForSelector('#onceContent p', { timeout: 5000 });
      await waitForTrackedHosts(['news.ycombinator.com']);
      assert.deepStrictEqual(await readActiveHomepages(), ['news.ycombinator.com']);
      assert.deepStrictEqual(await readLocalTracking(), { newUrls: legacyUrls });
      await selectedTab.close();
      await waitForVisit();
      await waitForTrackedHosts([]);
      assert.deepStrictEqual(await readActiveHomepages(), []);
    });

    it('removes the tracked hostname on close and records the selected site timer', async function () {
      const tab = await openTestPage(selectedPage);
      await waitForTrackedHosts(['news.ycombinator.com']);
      await tab.close();
      await waitForVisit();
      await waitForTrackedHosts([]);
      const stored = await readLocalTracking();
      assert.equal(typeof stored['Hacker News'], 'number');
      assert.deepStrictEqual(stored.newUrls, legacyUrls);
    });

    it('updates tracking when an already-open site is selected or removed', async function () {
      const tab = await openTestPage(techmeme);
      await setBlocklist([hackerNews, techmeme]);
      await waitForTrackedHosts(['techmeme.com']);
      await setBlocklist([hackerNews]);
      await waitForTrackedHosts([]);
      await tab.close();
      assert.deepStrictEqual((await readLocalTracking()).newUrls, legacyUrls);
    });

    async function waitForTrackedHosts(hosts) {
      await optionsPage.waitForFunction(async (hosts) => {
        const { selectedTabHosts = {} } = await chrome.storage.session.get('selectedTabHosts');
        return JSON.stringify(Object.values(selectedTabHosts).sort()) === JSON.stringify(hosts);
      }, { polling: 50, timeout: 5000 }, hosts);
    }

    function readActiveHomepages() {
      return optionsPage.evaluate(async () => {
        const { activeHomepageHosts = {} } = await chrome.storage.session.get('activeHomepageHosts');
        return Object.values(activeHomepageHosts);
      });
    }

    function readLocalTracking() {
      return optionsPage.evaluate(() =>
        chrome.storage.local.get(['newUrls', 'Hacker News', 'Example'])
      );
    }

    function setBlocklist(urls) {
      return optionsPage.evaluate((urls) => chrome.storage.local.set({
        onceBlockedWebsites: JSON.stringify(urls),
      }), urls);
    }

    async function waitForVisit() {
      await optionsPage.waitForFunction(async () => {
        const stored = await chrome.storage.local.get('Hacker News');
        return typeof stored['Hacker News'] === 'number';
      }, { polling: 50, timeout: 5000 });
    }
  });

  describe('Homepage navigation', function () {
    const unrelatedPage = 'https://example.test/';
    const x = 'https://x.com/';
    const cnn = 'https://www.cnn.com/';
    const edition = 'https://edition.cnn.com/';
    const cnbc = 'https://www.cnbc.com/';
    const cnbcWorld = cnbc + 'world/?region=world';
    const techmeme = 'https://techmeme.com/';
    const about = techmeme + 'about';
    const msn = 'https://www.msn.com/';
    const alternateHomepages = [
      ['BBC', 'https://www.bbc.com/', 'https://www.bbc.co.uk/', 'news'],
      ['Pinterest', 'https://www.pinterest.com/', 'https://uk.pinterest.com/', 'pin/123/'],
      ['Pinterest', 'https://www.pinterest.com/', 'https://fr.pinterest.com/', 'pin/123/'],
      ['Techmeme', techmeme, 'https://www.techmeme.com/', 'about'],
      ['Netflix', 'https://www.netflix.com/', 'https://www.netflix.com/browse', '/browse/genre/83'],
      ['Reddit', 'https://www.reddit.com/', 'https://old.reddit.com/', 'r/popular/'],
    ];

    beforeEach(async function () {
      const urls = [x, cnn, cnbc, techmeme, msn, ...alternateHomepages.map(([, url]) => url)];
      const timerKeys = ['X', 'CNN', 'CNBC', 'MSN', ...alternateHomepages.map(([name]) => name)];
      await optionsPage.evaluate(async (urls, timerKeys) => {
        await chrome.storage.local.remove(timerKeys);
        await chrome.storage.local.set({
          onceBlockedWebsites: JSON.stringify(urls),
          onceAggressiveMode: false,
        });
      }, urls, timerKeys);
    });

    afterEach(async function () {
      // Wait for tab-close bookkeeping before the next test resets its timers.
      await optionsPage.waitForFunction(async () => {
        const { selectedTabHosts = {}, activeHomepageHosts = {} } =
          await chrome.storage.session.get(['selectedTabHosts', 'activeHomepageHosts']);
        return Object.keys(selectedTabHosts).length === 0 &&
          Object.keys(activeHomepageHosts).length === 0;
      }, { polling: 50, timeout: 5000 });
    });

    it('allows returning to X from a photo until the tab leaves X', async function () {
      const photoPath = '/marocbourse/status/2137499273436745841/photo/1';
      const tab = await openFixture();
      try {
        await tab.goto(x + 'home');
        await tab.waitForSelector('#onceContent p');
        await tab.evaluate((path) => history.pushState({}, '', path), photoPath);
        await tab.waitForSelector('#onceContent', { hidden: true });
        await tab.evaluate(() => history.back());
        await tab.waitForSelector('#onceButton');
        assert.equal(await tab.$eval('#onceButton', (el) => el.textContent), 'OK');

        await tab.evaluate(() => history.pushState({}, '', '/marocbourse'));
        await tab.waitForSelector('#onceContent', { hidden: true });
        await tab.goto(unrelatedPage);
        await tab.goto(x + 'home');
        await tab.waitForSelector('#onceOverlay');
      } finally {
        await tab.close();
      }
    });

    it('shares the CNN timer between the main and international homepages', async function () {
      const tab = await openFixture({
        'https://cnn.com/': { status: 302, headers: { location: edition } },
      });
      try {
        await tab.goto('https://cnn.com/');
        assert.equal(tab.url(), edition);
        await tab.waitForSelector('#onceContent p');
        assert.match(await tab.$eval('#onceContent p', (el) => el.textContent), /CNN/);

        await tab.goto(cnn + 'world');
        assert.equal(await tab.$('#onceContent'), null);

        await tab.goto(unrelatedPage);
        await tab.goto(cnn);
        await tab.waitForSelector('#onceOverlay');
        assert.match(await tab.$eval('#onceContent h2', (el) => el.textContent), /CNN/);
      } finally {
        await tab.close();
      }
    });

    it('shares the CNBC timer between regional homepages with query strings', async function () {
      const tab = await openFixture({
        [cnbc]: { status: 302, headers: { location: cnbcWorld } },
      });
      try {
        await tab.goto(cnbc);
        assert.equal(tab.url(), cnbcWorld);
        await tab.waitForSelector('#onceContent p');
        assert.match(await tab.$eval('#onceContent p', (el) => el.textContent), /CNBC/);

        await tab.goto(cnbc + '2026/12/25/article.html?source=world');
        assert.equal(await tab.$('#onceContent'), null);

        await tab.goto(unrelatedPage);
        await tab.goto(cnbc + '?region=usa');
        await tab.waitForSelector('#onceOverlay');
        assert.match(await tab.$eval('#onceContent h2', (el) => el.textContent), /CNBC/);
      } finally {
        await tab.close();
      }
    });

    it('tracks MSN locale homepages and leaves articles accessible', async function () {
      const frenchEdition = msn + 'fr-xl';
      const tab = await openFixture({
        [msn]: { status: 302, headers: { location: frenchEdition } },
      });
      try {
        await tab.goto(msn);
        assert.equal(tab.url(), frenchEdition);
        await tab.waitForSelector('#onceContent p');
        assert.match(await tab.$eval('#onceContent p', (el) => el.textContent), /MSN/);

        await tab.goto(msn + 'fr-xl/actualites/article');
        assert.equal(await tab.$('#onceContent'), null);

        await tab.goto(unrelatedPage);
        await tab.goto(msn + 'en-us/?ocid=example');
        await tab.waitForSelector('#onceOverlay');
        assert.match(await tab.$eval('#onceContent h2', (el) => el.textContent), /MSN/);
      } finally {
        await tab.close();
      }
    });

    for (const [name, homepage, alternate, insidePage] of alternateHomepages) {
      const alternateUrl = new URL(alternate);
      it(`shares the ${name} timer with ${alternateUrl.host}${alternateUrl.pathname}`, async function () {
        const tab = await openFixture();
        try {
          await tab.goto(alternate + '?source=home');
          await tab.waitForSelector('#onceContent p');
          assert.match(await tab.$eval('#onceContent p', (el) => el.textContent), new RegExp(name));

          await tab.goto(new URL(insidePage, alternate).href);
          assert.equal(await tab.$('#onceContent'), null);

          await tab.goto(unrelatedPage);
          await tab.goto(homepage);
          await tab.waitForSelector('#onceOverlay');
          assert.match(await tab.$eval('#onceContent h2', (el) => el.textContent), new RegExp(name));
        } finally {
          await tab.close();
        }
      });
    }

    it('blocks Techmeme when returning through the About page in the same tab', async function () {
      const tab = await openFixture({
        [about]: {
          body: '<a href="/?from=about">Home</a>',
        },
      });
      try {
        await tab.goto(techmeme);
        await tab.waitForSelector('#onceContent p');

        await tab.goto(unrelatedPage);
        await tab.goto(about);
        assert.equal(await tab.$('#onceContent'), null);
        await Promise.all([tab.waitForNavigation(), tab.click('a')]);

        await tab.waitForSelector('#onceOverlay');
        assert.equal(await tab.$eval('#onceButton', (el) => el.textContent), 'Close tab');
      } finally {
        await tab.close();
      }
    });

    it('checks Techmeme on same-document navigation from About to the homepage', async function () {
      const tab = await openFixture();
      try {
        await tab.goto(about);
        assert.equal(await tab.$('#onceContent'), null);
        await tab.evaluate(() => history.pushState({}, '', '/'));
        await tab.waitForSelector('#onceContent p');
        assert.equal(await tab.$eval('#onceButton', (el) => el.textContent), 'OK');

        await tab.evaluate(() => history.pushState({}, '', '/about'));
        await tab.waitForSelector('#onceContent', { hidden: true });
        await optionsPage.evaluate(() => chrome.storage.local.set({ Techmeme: Date.now() }));
        await tab.evaluate(() => history.back());
        await tab.waitForSelector('#onceOverlay');
      } finally {
        await tab.close();
      }
    });

    async function openFixture(pages = {}) {
      const tab = await browser.newPage();
      await tab.setRequestInterception(true);
      tab.on('request', (request) => {
        if (!request.isNavigationRequest()) return request.abort();
        return request.respond({
          contentType: 'text/html',
          body: '<title>Homepage fixture</title><body></body>',
          ...pages[request.url()],
        });
      });
      return tab;
    }
  });

  after(async function () {
    if (browser) await browser.close();
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 3 });
  });
});

async function openTestPage(url) {
  const tab = await browser.newPage();
  await tab.setRequestInterception(true);
  tab.on('request', (request) => {
    if (request.isNavigationRequest()) {
      return request.respond({
        contentType: 'text/html',
        body: '<title>Test page</title><body></body>',
      });
    }
    return request.abort();
  });
  await tab.goto(url, { waitUntil: 'domcontentloaded' });
  return tab;
}

async function getServiceWorker() {
  const swTarget = await browser.waitForTarget(
    (t) =>
      t.type() === 'service_worker' &&
      t.url().startsWith(`chrome-extension://${extensionId}/`),
    { timeout: 5000 }
  );
  return await swTarget.worker();
}

async function boot() {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'once-test-'));
  browser = await puppeteer.launch({
    headless: false, // extensions are allowed only in head-full mode
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`,
      '--no-first-run',
      '--disable-default-apps',
      `--user-data-dir=${tmpDir}`,
    ],
  });

  // Wait for our extension's service worker to register
  const swTarget = await browser.waitForTarget(
    (t) =>
      t.type() === 'service_worker' &&
      t.url().includes('background.bundle.js'),
    { timeout: 15000 }
  );
  extensionId = new URL(swTarget.url()).hostname;

  // The extension auto-opens the options page on install; find that tab
  await new Promise((r) => setTimeout(r, 500));
  const pages = await browser.pages();
  optionsPage = pages.find((p) =>
    p.url().includes(`chrome-extension://${extensionId}/options.html`)
  );
  if (!optionsPage) {
    optionsPage = await browser.newPage();
    await optionsPage.goto(
      `chrome-extension://${extensionId}/options.html`,
      { waitUntil: 'domcontentloaded' }
    );
  }
}
