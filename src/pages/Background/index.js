import { getWebsiteName } from './../Options/default-websites';
import homepageAliases from '../../shared/homepage-aliases.json';
import { recordBlock, migrateStats, getStatsForOverlay } from '../../shared/stats.js';

chrome.runtime.onInstalled.addListener(function (details) {
  if (details.reason === 'install') {
    chrome.runtime.openOptionsPage();
  }
  if (details.reason === 'install' || details.reason === 'update') {
    migrateStats();
    queueTabUpdate(refreshSelectedTabs);
  }
});

chrome.action.onClicked.addListener(() => {
  chrome.runtime.openOptionsPage();
});

chrome.runtime.onMessage.addListener(function (request, sender, sendResponse) {
  (async () => {
    try {
      if (request.type === 'openOptions') {
        const optionsUrl = chrome.runtime.getURL('options.html');
        chrome.tabs.create({ url: optionsUrl });
      } else if (request.type === 'openStats') {
        const optionsUrl = chrome.runtime.getURL('options.html?tab=stats');
        chrome.tabs.create({ url: optionsUrl });
      } else if (request.type === 'closeTab') {
        chrome.tabs.remove(sender.tab.id);
      } else if (request.type === 'checkWebsite') {
        const response = await queueTabUpdate(() =>
          checkWebsite(request.url, sender.tab.id)
        );
        sendResponse(response);
      }
    } catch (err) {
      console.error('[Once background error]', err);
      sendResponse(false);
    }
  })();

  return true;
});

async function isAggressiveModeEnabled() {
  const storage = await chrome.storage.local.get('onceAggressiveMode');
  return storage.onceAggressiveMode === true;
}

async function isGlobalTimerActive() {
  const storage = await chrome.storage.local.get('onceGlobalTimestamp');
  if (!storage.onceGlobalTimestamp) return false;
  return Date.now() - storage.onceGlobalTimestamp < 60 * 60 * 1000;
}

function getBlockedHomepage(url, selectedWebsites) {
  let page;
  try {
    page = new URL(url);
  } catch {
    return null;
  }

  const route = page.origin + page.pathname;
  const isMsnEdition =
    page.origin === 'https://www.msn.com' &&
    /^\/[a-z]{2}-[a-z]{2}\/?$/i.test(page.pathname);
  const website = isMsnEdition
    ? 'https://www.msn.com/'
    : homepageAliases[route] ?? route;
  return selectedWebsites.includes(website) || selectedWebsites.includes(route)
    ? new URL(website).hostname
    : null;
}

async function getSelectedWebsites() {
  const { onceBlockedWebsites } = await chrome.storage.local.get('onceBlockedWebsites');
  return JSON.parse(onceBlockedWebsites || '[]');
}

function getHostname(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

function getSelectedHosts(selectedWebsites) {
  const hosts = new Map();
  for (const website of selectedWebsites) {
    const host = getHostname(website);
    if (host) hosts.set(host, getHostname(homepageAliases[website] ?? website));
  }
  for (const [alias, homepage] of Object.entries(homepageAliases)) {
    if (selectedWebsites.includes(homepage)) {
      hosts.set(getHostname(alias), getHostname(homepage));
    }
  }
  return hosts;
}

async function checkWebsite(url, tabId) {
  const homepageHost = getBlockedHomepage(url, await getSelectedWebsites());
  if (!homepageHost) return false;

  const websiteName = getWebsiteName(homepageHost);
  const aggressive = await isAggressiveModeEnabled();
  const timer = aggressive ? 'onceGlobalTimestamp' : websiteName;
  const shouldBlock = aggressive
    ? await isGlobalTimerActive()
    : await isLastVisitLessThanOneHour(websiteName);

  if (shouldBlock) {
    const { newBlockedTimes, streak } = await recordBlock(websiteName);
    const overlayStats = getStatsForOverlay(newBlockedTimes, streak);
    const { onceGlobalTriggerSite } = aggressive
      ? await chrome.storage.local.get('onceGlobalTriggerSite')
      : {};

    return {
      blockWebsite: true,
      websiteName,
      triggerSite: onceGlobalTriggerSite,
      timeAgo: await timeAgo(timer),
      timeRemaining: await timeRemaining(timer),
      blockedTimes: newBlockedTimes.toString(),
      streak: overlayStats.streak,
      timeSaved: overlayStats.timeSaved,
    };
  }

  if (aggressive) {
    await chrome.storage.local.set({
      onceGlobalTimestamp: Date.now(),
      onceGlobalTriggerSite: websiteName,
    });
  } else {
    const { activeHomepageHosts = {} } = await chrome.storage.session.get('activeHomepageHosts');
    activeHomepageHosts[tabId] = homepageHost;
    await chrome.storage.session.set({ activeHomepageHosts });
  }

  return { showOnboarding: true, websiteName, aggressiveMode: aggressive };
}

async function isLastVisitLessThanOneHour(websiteName) {
  const lastVisit = await chrome.storage.local.get([websiteName]);
  if (!lastVisit[websiteName]) return false;
  return Date.now() - lastVisit[websiteName] < 60 * 60 * 1000;
}

function maybePluralize(count, noun, suffix = 's') {
  return `${count} ${noun}${count !== 1 ? suffix : ''}`;
}

async function timeAgo(websiteName) {
  let prev = await chrome.storage.local.get([websiteName]);
  prev = prev[websiteName] ?? 0;

  var ms_Min = 60 * 1000;
  var ms_Hour = ms_Min * 60;
  var ms_Day = ms_Hour * 24;
  var diff = Date.now() - prev;

  if (diff < ms_Min) {
    return maybePluralize(Math.round(diff / 1000), 'second') + ' ago';
  } else if (diff < ms_Hour) {
    return maybePluralize(Math.round(diff / ms_Min), 'minute') + ' ago';
  } else if (diff < ms_Day) {
    return maybePluralize(Math.round(diff / ms_Hour), 'hour') + ' ago';
  }
}

async function timeRemaining(websiteName) {
  let prev = await chrome.storage.local.get([websiteName]);
  prev = prev[websiteName] ?? 0;

  var ms_Min = 60 * 1000;
  var ms_Hour = ms_Min * 60;
  var diff = Date.now() - prev;

  if (diff < ms_Min) {
    return '1 hour';
  } else if (diff < ms_Hour) {
    return maybePluralize(60 - Math.round(diff / ms_Min), 'minute');
  }
}

// Apply navigation, selection changes, checks, and closures in event order.
let tabUpdates = Promise.resolve();
function queueTabUpdate(update) {
  const pending = tabUpdates.then(update);
  tabUpdates = pending.catch((err) => console.error('[Once tab tracking error]', err));
  return pending;
}

async function refreshSelectedTabs() {
  const selectedWebsites = await getSelectedWebsites();
  const selectedHosts = getSelectedHosts(selectedWebsites);
  const selectedHomepageHosts = new Set(selectedHosts.values());
  const { activeHomepageHosts: previousHomepages = {} } =
    await chrome.storage.session.get('activeHomepageHosts');
  const selectedTabHosts = {};
  const activeHomepageHosts = {};

  for (const tab of await chrome.tabs.query({})) {
    const hostname = getHostname(tab.url);
    if (selectedHosts.has(hostname)) selectedTabHosts[tab.id] = hostname;
    const homepageHost = previousHomepages[tab.id];
    if (selectedHomepageHosts.has(homepageHost)) {
      activeHomepageHosts[tab.id] = homepageHost;
    }
  }
  await chrome.storage.session.set({ selectedTabHosts, activeHomepageHosts });
}

async function recordVisit(hostname) {
  if (!hostname || await isAggressiveModeEnabled()) return;

  const websiteName = getWebsiteName(hostname);
  if (!(await isLastVisitLessThanOneHour(websiteName))) {
    await chrome.storage.local.set({ [websiteName]: Date.now() });
  }
}

chrome.runtime.onStartup.addListener(() => queueTabUpdate(refreshSelectedTabs));
chrome.tabs.onReplaced.addListener(() => queueTabUpdate(refreshSelectedTabs));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.onceBlockedWebsites) {
    queueTabUpdate(refreshSelectedTabs);
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  const url = changeInfo.url || (changeInfo.status === 'complete' && tab.url);
  if (!url) return;

  queueTabUpdate(async () => {
    const selectedWebsites = await getSelectedWebsites();
    const selectedHosts = getSelectedHosts(selectedWebsites);
    const { selectedTabHosts = {}, activeHomepageHosts = {} } =
      await chrome.storage.session.get(['selectedTabHosts', 'activeHomepageHosts']);
    const hostname = getHostname(url);
    const selectedHost = selectedHosts.has(hostname) ? hostname : undefined;
    const activeHomepage = activeHomepageHosts[tabId];

    const updates = {};
    if (selectedHost !== selectedTabHosts[tabId]) {
      if (selectedHost) selectedTabHosts[tabId] = selectedHost;
      else delete selectedTabHosts[tabId];
      updates.selectedTabHosts = selectedTabHosts;
    }
    if (activeHomepage && activeHomepage !== getBlockedHomepage(url, selectedWebsites)) {
      if (Array.from(selectedHosts.values()).includes(activeHomepage)) {
        await recordVisit(activeHomepage);
      }
      delete activeHomepageHosts[tabId];
      updates.activeHomepageHosts = activeHomepageHosts;
    }
    if (Object.keys(updates).length) await chrome.storage.session.set(updates);
  });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  queueTabUpdate(async () => {
    const { selectedTabHosts = {}, activeHomepageHosts = {} } =
      await chrome.storage.session.get(['selectedTabHosts', 'activeHomepageHosts']);
    const hostname = selectedTabHosts[tabId] || activeHomepageHosts[tabId];
    if (!hostname) return;

    try {
      const selectedHosts = getSelectedHosts(await getSelectedWebsites());
      await recordVisit(selectedHosts.get(hostname));
    } finally {
      delete selectedTabHosts[tabId];
      delete activeHomepageHosts[tabId];
      await chrome.storage.session.set({ selectedTabHosts, activeHomepageHosts });
    }
  });
});
