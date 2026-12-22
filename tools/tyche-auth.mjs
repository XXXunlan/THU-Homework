// MV3 prototype. Call once at worker startup, before creating any OJ tab.
// The caller supplies the outer account only. No account is persisted here.
const target = new URL('http://166.111.236.164:6080/tyche/');
const filter = {urls: [target.protocol+'//'+target.hostname+'/tyche/*']};
const lifetime = 30000;

export function isTycheChallenge(d) {
  if (d.isProxy !== false || d.statusCode !== 401 || d.scheme?.toLowerCase() !== 'basic' ||
      d.realm !== 'Input password' || d.challenger?.host !== target.hostname ||
      d.challenger.port !== Number(target.port) || d.frameId !== 0) return false;
  const url = new URL(d.url);
  return url.origin === target.origin && !url.username && !url.password &&
    url.pathname.startsWith(target.pathname) &&
    (d.type === 'main_frame' || d.initiator === target.origin);
}

export function installTycheAuth(getCredentials) {
  // At most one credential submission per explicitly opened test tab, including
  // simultaneous resource challenges and repeated 401s with a new request ID.
  const active = new Map();
  const disarm = id => {
    clearTimeout(active.get(id)?.timer);
    active.delete(id);
  };
  chrome.tabs.onRemoved.addListener(disarm);
  chrome.webRequest.onAuthRequired.addListener((d, respond) => {
    const attempt = active.get(d.tabId);
    if (!attempt || !isTycheChallenge(d)) return respond({});
    if (attempt.sent) return respond({cancel:true});
    attempt.sent = true;
    const timeout = setTimeout(() => finish({cancel:true}), 4000);
    let pending = true;
    function finish(response) {
      if (!pending) return;
      pending = false;
      clearTimeout(timeout);
      respond(response);
    }
    Promise.resolve().then(getCredentials).then(pair => {
      if (active.get(d.tabId) !== attempt ||
          typeof pair?.username !== 'string' || !pair.username || pair.username.includes(':') ||
          typeof pair.password !== 'string' || !pair.password) {
        finish({cancel:true});
        return;
      }
      finish({authCredentials:{username:pair.username,password:pair.password}});
    }, () => finish({cancel:true}));
  }, filter, ['asyncBlocking']);

  return async function openTycheLogin() {
    // Register the tab before navigating so even an immediate 401 is handled.
    const {id} = await chrome.tabs.create({url:'about:blank',active:false});
    active.set(id,{sent:false,timer:setTimeout(()=>disarm(id),lifetime)});
    try {
      await chrome.tabs.update(id,{url:target.href+'#!html/Login.html'});
      return id;
    } catch (error) {
      disarm(id);
      throw error;
    }
  };
}
