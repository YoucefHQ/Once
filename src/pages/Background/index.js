import { getWebsiteName } from './../Options/default-websites';
import { recordBlock, migrateStats, getStatsForOverlay } from '../../shared/stats.js';

let tabUpdates = Promise.resolve();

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
      const hostname = getHostname(request.url);
      if (hostname && (await getSelectedHosts()).has(hostname)) {
        const websiteName = getWebsiteName(hostname);
        const aggressive = await isAggressiveModeEnabled();

        if (aggressive) {
          if (await isGlobalTimerActive()) {
            const { newBlockedTimes, streak } = await recordBlock(websiteName);
            const overlayStats = getStatsForOverlay(newBlockedTimes, streak);

            const storage = await chrome.storage.local.get('onceGlobalTriggerSite');

            sendResponse({
              blockWebsite: true,
              websiteName: websiteName,
              triggerSite: storage.onceGlobalTriggerSite,
              timeAgo: await timeAgo('onceGlobalTimestamp'),
              timeRemaining: await timeRemaining('onceGlobalTimestamp'),
              blockedTimes: newBlockedTimes.toString(),
              streak: overlayStats.streak,
              timeSaved: overlayStats.timeSaved,
            });
          } else {
            await chrome.storage.local.set({
              onceGlobalTimestamp: Date.now(),
              onceGlobalTriggerSite: websiteName,
            });

            sendResponse({
              showOnboarding: true,
              websiteName: websiteName,
              aggressiveMode: true,
            });
          }
        } else if (await isLastVisitLessThanOneHour(websiteName)) {
          const { newBlockedTimes, streak } = await recordBlock(websiteName);
          const overlayStats = getStatsForOverlay(newBlockedTimes, streak);

          sendResponse({
            blockWebsite: true,
            websiteName: websiteName,
            timeAgo: await timeAgo(websiteName),
            timeRemaining: await timeRemaining(websiteName),
            blockedTimes: newBlockedTimes.toString(),
            streak: overlayStats.streak,
            timeSaved: overlayStats.timeSaved,
          });
        } else {
          sendResponse({
            showOnboarding: true,
            websiteName: websiteName,
          });
        }
      } else {
        sendResponse(false);
      }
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

function getHostname(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

async function getSelectedHosts() {
  const { onceBlockedWebsites } = await chrome.storage.local.get('onceBlockedWebsites');
  const websites = JSON.parse(onceBlockedWebsites || '[]');
  return new Set(websites.map(getHostname).filter(Boolean));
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

function queueTabUpdate(update) {
  // Apply navigation, selection changes, and tab closures in event order.
  tabUpdates = tabUpdates.then(update).catch((error) => {
    console.error('[Once tab tracking error]', error);
  });
}

async function refreshSelectedTabs(replacedTabId) {
  const selectedHosts = await getSelectedHosts();
  const { selectedTabHosts = {} } = await chrome.storage.session.get('selectedTabHosts');
  delete selectedTabHosts[replacedTabId];
  for (const [tabId, hostname] of Object.entries(selectedTabHosts)) {
    if (!selectedHosts.has(hostname)) delete selectedTabHosts[tabId];
  }
  for (const tab of await chrome.tabs.query({})) {
    const hostname = getHostname(tab.url);
    if (selectedHosts.has(hostname)) {
      selectedTabHosts[tab.id] = hostname;
    } else {
      delete selectedTabHosts[tab.id];
    }
  }
  await chrome.storage.session.set({ selectedTabHosts });
}

chrome.runtime.onStartup.addListener(() => queueTabUpdate(refreshSelectedTabs));
chrome.tabs.onReplaced.addListener((_addedTabId, removedTabId) => {
  queueTabUpdate(() => refreshSelectedTabs(removedTabId));
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.onceBlockedWebsites) {
    queueTabUpdate(refreshSelectedTabs);
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  const url = changeInfo.url || (changeInfo.status === 'complete' && tab.url);
  if (!url) return;
  const hostname = getHostname(url);
  queueTabUpdate(async () => {
    const { selectedTabHosts = {} } = await chrome.storage.session.get('selectedTabHosts');
    const selectedHost = (await getSelectedHosts()).has(hostname) ? hostname : undefined;
    if (selectedHost === selectedTabHosts[tabId]) return;

    if (selectedHost) {
      selectedTabHosts[tabId] = selectedHost;
    } else {
      delete selectedTabHosts[tabId];
    }
    await chrome.storage.session.set({ selectedTabHosts });
  });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  queueTabUpdate(async () => {
    const { selectedTabHosts = {} } = await chrome.storage.session.get('selectedTabHosts');
    const hostname = selectedTabHosts[tabId];
    if (!hostname) return;

    delete selectedTabHosts[tabId];
    await chrome.storage.session.set({ selectedTabHosts });

    if (!(await getSelectedHosts()).has(hostname) || await isAggressiveModeEnabled()) return;

    const websiteName = getWebsiteName(hostname);
    if (!(await isLastVisitLessThanOneHour(websiteName))) {
      await chrome.storage.local.set({ [websiteName]: Date.now() });
    }
  });
});
