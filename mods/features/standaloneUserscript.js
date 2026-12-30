/* Restricted-network playback support for Cobalt/Android TV.
 * All non-YouTube API traffic is intentionally fail-closed. The local
 * standalone service still proxies the small allow-list of media/image hosts.
 */
const TAG = 'TIZENTUBE_CUSTOM';
const PLAYER_PATH = '/youtubei/v1/player';
const VISITOR_PATH = '/youtubei/v1/visitor_id';
const ANDROID_VR_UA =
    'com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12; en_US; Oculus Quest 3; Build/SQ3A.220605.009.A1; Cronet/132.0.6808.3)';
const ANDROID_VR_CLIENT = {
    clientName: 'ANDROID_VR',
    clientVersion: '1.65.10',
    clientId: '28',
    deviceMake: 'Oculus',
    deviceModel: 'Quest 3',
    androidSdkVersion: 32,
    osName: 'Android',
    osVersion: '12'
};

let visitorData = null;
let visitorPromise = null;

function log(message, extra) {
    try { console.debug(`[${TAG}] ${message}`, extra || ''); } catch (_) {}
}

function absoluteUrl(value) {
    if (value instanceof Request) return new URL(value.url, window.location.origin);
    return new URL(String(value || ''), window.location.origin);
}

function isHost(host, name) {
    return host === name || host.endsWith(`.${name}`);
}

function isBlocked(host) {
    return isHost(host, 'accounts.google.com') ||
        isHost(host, 'play.googleapis.com') ||
        isHost(host, 'googleapis.com') ||
        isHost(host, 'gstatic.com') ||
        isHost(host, 'googleusercontent.com') ||
        isHost(host, 'ggpht.com') && !isHost(host, 'yt3.ggpht.com');
}

function rewriteUrl(value) {
    const original = absoluteUrl(value);
    const host = original.hostname.toLowerCase();
    const useLocalProxy = window.location.hostname === 'localhost' ||
        window.location.hostname === '127.0.0.1';

    if (host === 'localhost' || host === '127.0.0.1') {
        return original.toString();
    }

    // InnerTube is reachable through www.youtube.com on the restricted bundle.
    const isInnerTube = host === 'youtubei.googleapis.com' ||
        (host === 'www.googleapis.com' && original.pathname.startsWith('/youtubei/'));
    if (isInnerTube) {
        original.protocol = 'https:';
        original.hostname = 'www.youtube.com';
        log(`REWRITE ${host} -> www.youtube.com${original.pathname}`);
    } else if (isBlocked(host)) {
        log(`BLOCK ${original.href}`);
        return null;
    }

    // The standalone proxy terminates these requests locally, so Cobalt does
    // not need to open a connection to an otherwise unapproved hostname.
    const allowed = isHost(original.hostname, 'youtube.com') ||
        isHost(original.hostname, 'googlevideo.com') ||
        isHost(original.hostname, 'i.ytimg.com') ||
        isHost(original.hostname, 'yt3.ggpht.com');
    if (!allowed) {
        log(`BLOCK non-allowlisted host ${original.hostname}`);
        return null;
    }

    if (isHost(original.hostname, 'youtube.com')) {
        if (!useLocalProxy) return original.toString();
        original.protocol = 'http:';
        original.host = 'localhost:8099';
        return original.toString();
    }
    if (!useLocalProxy) return original.toString();
    return `http://localhost:8099/cors-bypass/${original.toString()}`;
}

function androidVrBody(body) {
    if (!body || typeof body !== 'object') return body;
    const context = body.context || {};
    const oldClient = context.client || {};
    const result = Object.assign({}, body, {
        context: Object.assign({}, context, {
            client: Object.assign({}, ANDROID_VR_CLIENT,
                visitorData ? { visitorData } : {},
                oldClient.visitorData && !visitorData ? { visitorData: oldClient.visitorData } : {})
        })
    });
    if (!visitorData && result.context.client.visitorData) visitorData = result.context.client.visitorData;
    return result;
}

function getVisitorData() {
    if (visitorData) return Promise.resolve(visitorData);
    if (visitorPromise) return visitorPromise;
    visitorPromise = window.fetch(`https://www.youtube.com${VISITOR_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': ANDROID_VR_UA },
        body: JSON.stringify({ context: { client: ANDROID_VR_CLIENT } })
    }).then(response => response.ok ? response.json() : null)
        .then(data => {
            visitorData = data && (data.visitorData || data.visitorId || data.data?.visitorData);
            return visitorData;
        }).catch(error => { log('visitorData unavailable; continuing as guest', error); return null; });
    return visitorPromise;
}

function formatIsUsable(format) {
    const mime = String(format.mimeType || '').toLowerCase();
    const codec = String(format.codecs || mime).toLowerCase();
    const width = Number(format.width || 0);
    const height = Number(format.height || 0);
    const fps = Number(format.fps || 0);
    return mime.startsWith('video/mp4') && codec.includes('avc1') &&
        (!height || height <= 1080) && (!width || width <= 1920) && (!fps || fps <= 30) &&
        !/vp9|av01|hdr|webm/i.test(`${mime} ${codec}`);
}

function filterStreamingData(data) {
    if (!data || typeof data !== 'object') return data;
    const result = Object.assign({}, data);
    for (const key of ['formats', 'adaptiveFormats']) {
        if (Array.isArray(result[key])) {
            const usable = result[key].filter(formatIsUsable);
            result[key] = usable;
            usable.slice(0, 3).forEach(f => log(`format ${f.mimeType} itag=${f.itag} ${f.width || 0}x${f.height || 0}/${f.fps || 0}fps`));
        }
    }
    return result;
}

function filterPlayerResponse(payload) {
    if (!payload || typeof payload !== 'object') return payload;
    if (payload.streamingData) {
        payload = Object.assign({}, payload, { streamingData: filterStreamingData(payload.streamingData) });
    }
    return payload;
}

function bodyToJson(body) {
    if (typeof body !== 'string') return Promise.resolve(null);
    try { return Promise.resolve(JSON.parse(body)); } catch (_) { return Promise.resolve(null); }
}

function makeBlockedResponse() {
    return Promise.reject(new TypeError('Blocked by TizenTube restricted-network policy'));
}

function installFetchPatch() {
    const originalFetch = window.fetch;
    if (!originalFetch || originalFetch.__tizentubeRestricted) return;
    const patched = function(input, init) {
        const sourceUrl = input instanceof Request ? input.url : input;
        const target = rewriteUrl(sourceUrl);
        if (!target) return makeBlockedResponse();
        const sourceRequest = input instanceof Request ? input : null;
        const method = String((init && init.method) || (sourceRequest && sourceRequest.method) || 'GET').toUpperCase();
        const isPlayer = new URL(target, window.location.href).pathname === PLAYER_PATH;
        const options = Object.assign({}, init || {});
        let headers = new Headers(sourceRequest ? sourceRequest.headers : (options.headers || {}));
        if (isPlayer) {
            headers.set('user-agent', ANDROID_VR_UA);
            options.headers = headers;
            const rawBody = options.body !== undefined ? options.body : null;
            if (rawBody !== null || sourceRequest) {
                const readBody = sourceRequest ? sourceRequest.clone().text() : Promise.resolve(rawBody);
                return readBody.then(bodyToJson).then(payload => getVisitorData().then(() => {
                    options.body = JSON.stringify(androidVrBody(payload || {}));
                    log(`PLAYER client=${ANDROID_VR_CLIENT.clientName} visitor=${visitorData ? 'yes' : 'no'}`);
                    return originalFetch.call(this, target, options).then(response =>
                        response.clone().json().then(json => {
                            const filtered = filterPlayerResponse(json);
                            const cleanHeaders = new Headers(response.headers);
                            cleanHeaders.delete('content-encoding');
                            cleanHeaders.delete('content-length');
                            return new Response(JSON.stringify(filtered), { status: response.status, headers: cleanHeaders });
                        }).catch(() => response));
                }));
            }
        }
        if (sourceRequest) return originalFetch.call(this, new Request(target, Object.assign({}, options, { headers })));
        return originalFetch.call(this, target, options);
    };
    patched.__tizentubeRestricted = true;
    window.fetch = patched;
}

function installXhrPatch() {
    const originalOpen = XMLHttpRequest.prototype.open;
    const originalSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function(method, url, async, user, password) {
        const target = rewriteUrl(url);
        this.__tizentubeBlocked = !target;
        this.__tizentubePlayer = target && new URL(target, window.location.href).pathname === PLAYER_PATH;
        if (this.__tizentubePlayer) this.__tizentubeTarget = target;
        return originalOpen.call(this, method, target || 'http://localhost:8099/__blocked__', async === undefined ? true : async, user, password);
    };
    const originalSetRequestHeader = XMLHttpRequest.prototype.setRequestHeader;
    XMLHttpRequest.prototype.setRequestHeader = function(name, value) {
        if (this.__tizentubePlayer && String(name).toLowerCase() === 'user-agent') return;
        return originalSetRequestHeader.call(this, name, value);
    };
    XMLHttpRequest.prototype.send = function(body) {
        if (!this.__tizentubePlayer || typeof body !== 'string') {
            return originalSend.call(this, body);
        }
        return getVisitorData().then(() => bodyToJson(body)).then(payload => {
            log(`XHR PLAYER client=${ANDROID_VR_CLIENT.clientName} visitor=${visitorData ? 'yes' : 'no'}`);
            return originalSend.call(this, JSON.stringify(androidVrBody(payload || {})));
        });
    };

    const originalSetAttribute = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function(name, value) {
        const isMedia = typeof HTMLMediaElement !== 'undefined' && this instanceof HTMLMediaElement;
        const isSource = typeof HTMLSourceElement !== 'undefined' && this instanceof HTMLSourceElement;
        const isImage = typeof HTMLImageElement !== 'undefined' && this instanceof HTMLImageElement;
        if (String(name).toLowerCase() === 'src' && (isMedia || isSource || isImage)) {
            const rewritten = rewriteUrl(value);
            if (!rewritten) return;
            return originalSetAttribute.call(this, name, rewritten);
        }
        return originalSetAttribute.call(this, name, value);
    };
}

export default function initRestrictedNetworkPatches() {
    installFetchPatch();
    if (window.XMLHttpRequest) installXhrPatch();
    log('restricted-network mode enabled; guest ANDROID_VR playback active');
}
