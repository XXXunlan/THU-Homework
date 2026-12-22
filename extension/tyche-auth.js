'use strict';
// Respond only to the outer HTTP Basic challenge.
(() => {
  const target = new URL('http://166.111.236.164:6080/tyche/');
  const filter = {urls: [target.protocol+'//'+target.hostname+'/tyche/*']};

  function isTycheChallenge(d) {
    if (d.isProxy !== false || d.statusCode !== 401 || d.scheme?.toLowerCase() !== 'basic' ||
        d.realm !== 'Input password' || d.challenger?.host !== target.hostname ||
        d.challenger.port !== Number(target.port) || d.frameId !== 0 || !(d.tabId >= 0)) return false;
    const url = new URL(d.url);
    return url.origin === target.origin && !url.username && !url.password &&
      url.pathname.startsWith(target.pathname) &&
      (d.type === 'main_frame' || d.initiator === target.origin);
  }

  async function readAccount() {
    const {outer}=await Tyche.settings();
    return outer ? {username:'cs',password:outer} : null;
  }

  if (typeof chrome === 'undefined') {
    // Let the offline Node tests check the exact production filter.
    if (typeof module !== 'undefined') module.exports = {isTycheChallenge};
    return;
  }
  if (!chrome.webRequest?.onAuthRequired) return;

  const attempted = new Set();
  const forget = d => attempted.delete(d.requestId);
  chrome.webRequest.onCompleted.addListener(forget,filter);
  chrome.webRequest.onErrorOccurred.addListener(forget,filter);
  chrome.webRequest.onAuthRequired.addListener((d, respond) => {
    if (!isTycheChallenge(d)) return respond({});
    // Edge keeps the request ID across authentication retries. Stop on rejection.
    if (attempted.has(d.requestId)) return respond({cancel:true});
    attempted.add(d.requestId);
    readAccount().catch(()=>null).then(account=>{
      if (!account) {
        attempted.delete(d.requestId);
        respond({}); // An unconfigured installation uses the normal Edge prompt.
        return;
      }
      respond({authCredentials:account});
    });
  }, filter, ['asyncBlocking']);
})();
