(function (root) {
  'use strict';

  // Calidad de reproducción. El modo automático usa lo que dice Android de la red:
  // sin límite de datos (Wi-Fi, cable) o medida (datos móviles, zona compartida).

  var STORAGE_KEY = 'sonaris-kv.android.quality.v1';
  var STALL_WINDOW_MS = 60000;
  var STALLS_TO_DOWNGRADE = 3;
  var BITRATES = [128, 192, 256];
  var DEFAULTS = { mode: 'max', bitrate: 256, protect: true, preload: true, lyricsWifi: false,
    downloadMode: 'max', downloadWifi: true };
  // Formatos que ExoPlayer reproduce sin convertir. Un ALAC dentro de .m4a depende
  // del teléfono: si no puede, se pasa a la siguiente fuente (FLAC sin pérdida).
  var NATIVE = ['mp3', 'm4a', 'm4b', 'mp4', 'aac', 'flac', 'wav', 'ogg', 'oga', 'opus', 'webm', 'mka'];
  var LOSSLESS_UNSUPPORTED = ['aif', 'aiff', 'alac', 'caf', 'ape', 'wv', 'dsf', 'dff', 'tta', 'tak', 'shn'];

  var LOSSY = ['mp3', 'aac', 'ogg', 'oga', 'opus', 'webm'];

  var settings = load();
  var listeners = [];
  var network = currentNetwork();
  var stalls = [];
  var degraded = false;
  // 'tele' mientras se envía la música a una tele Samsung.
  var output = '';
  var TV_NATIVE = ['mp3', 'm4a', 'm4b', 'mp4', 'aac'];
  var warmed = Object.create(null);

  function currentNetwork() {
    return root.SonarisAndroid && root.SonarisAndroid.network ? root.SonarisAndroid.network() : 'unknown';
  }

  function load() {
    var saved = null;
    try { saved = JSON.parse(root.localStorage.getItem(STORAGE_KEY)); } catch (error) { saved = null; }
    saved = saved || {};
    return {
      mode: ['max', 'aac', 'auto'].indexOf(saved.mode) >= 0 ? saved.mode : DEFAULTS.mode,
      bitrate: BITRATES.indexOf(saved.bitrate) >= 0 ? saved.bitrate : DEFAULTS.bitrate,
      protect: saved.protect === undefined ? DEFAULTS.protect : Boolean(saved.protect),
      preload: saved.preload === undefined ? DEFAULTS.preload : Boolean(saved.preload),
      lyricsWifi: Boolean(saved.lyricsWifi),
      downloadMode: saved.downloadMode === 'aac' ? 'aac' : DEFAULTS.downloadMode,
      downloadWifi: saved.downloadWifi === undefined ? DEFAULTS.downloadWifi : Boolean(saved.downloadWifi)
    };
  }

  function save() {
    try { root.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings)); } catch (error) { /* Opcional. */ }
  }

  function emit() {
    var state = getState();
    listeners.slice().forEach(function (listener) { listener(state); });
  }

  function setNetwork(value) {
    if (value === network) return;
    network = value;
    // Al cambiar de red, la rebaja por cortes deja de tener sentido.
    degraded = false;
    stalls = [];
    emit();
  }

  function refresh() {
    setNetwork(currentNetwork());
    return Promise.resolve(getState());
  }

  // 'max' (original) o 'aac'. Sin saber la red, el modo automático ahorra datos.
  function effective() {
    var base = settings.mode === 'auto' ? (network === 'unmetered' ? 'max' : 'aac') : settings.mode;
    return degraded && settings.protect ? 'aac' : base;
  }

  function raw(label) { return { params: { format: 'raw' }, transcoded: false, label: label }; }

  function transcode(format, bitrate, estimate) {
    var params = { format: format };
    if (bitrate) params.maxBitRate = bitrate;
    if (estimate) params.estimateContentLength = 'true';
    return { params: params, transcoded: true,
      label: format.toUpperCase() + (bitrate ? ' ' + bitrate : '') };
  }

  function describeOriginal(track) {
    var suffix = String(track.suffix || '').toUpperCase() || 'Original';
    return suffix + (track.bitDepth && track.samplingRate ?
      ' ' + track.bitDepth + '/' + Math.round(track.samplingRate / 100) / 10 :
      track.bitRate ? ' ' + track.bitRate : '');
  }

  function playable(suffix) {
    return !suffix || NATIVE.indexOf(suffix) >= 0;
  }

  // Fuentes a probar, en orden: si el reproductor rechaza una, se pasa a la siguiente.
  function sources(track, canPlayType, quality, remoteOnly) {
    // Lo descargado suena desde el móvil; el servidor queda de reserva.
    var local = !remoteOnly && output !== 'tele' && root.SonarisDownloads && root.SonarisDownloads.local &&
      root.SonarisDownloads.local(track);
    if (local) return [local].concat(sources(track, canPlayType, quality, true));
    quality = quality || effective();
    var suffix = String((track && track.suffix) || '').toLowerCase();
    var bitrate = settings.bitrate;
    var list = [];
    // Una descarga se hace para el móvil aunque la música esté sonando en la tele.
    if (output === 'tele' && !remoteOnly) {
      // Tizen no reproduce bien el FLAC directo (igual que su app): va en MP3.
      if (TV_NATIVE.indexOf(suffix) >= 0) list.push(raw(describeOriginal(track)));
      list.push(transcode('mp3', 320), transcode('aac', 256));
      return list;
    }
    var native = playable(suffix);
    if (quality === 'max') {
      if (native) list.push(raw(describeOriginal(track || {})));
      if (!native && LOSSLESS_UNSUPPORTED.indexOf(suffix) >= 0) list.push(transcode('flac'));
      if (native) {
        // Pasar a FLAC algo ya comprimido multiplica el peso sin ganar nada.
        if (suffix === 'flac' || !suffix || LOSSY.indexOf(suffix) >= 0) list.push(transcode('aac', 256));
        else list.push(transcode('flac'), transcode('aac', 256));
      } else list.push(transcode('aac', 256));
      list.push(transcode('mp3', 320));
      return list;
    }
    // Un archivo que ya pesa poco no se vuelve a comprimir.
    var light = native && (suffix === 'm4a' || LOSSY.indexOf(suffix) >= 0) &&
      Number(track.bitRate) > 0 && Number(track.bitRate) <= bitrate;
    if (light) list.push(raw(describeOriginal(track)));
    list.push(transcode('aac', bitrate), transcode('aac', bitrate, true), transcode('mp3', bitrate));
    if (!light && native) list.push(raw(describeOriginal(track || {})));
    return list;
  }

  // Varios cortes seguidos en poco tiempo: se baja a AAC hasta cambiar de red.
  function reportStall() {
    var now = Date.now();
    stalls = stalls.filter(function (at) { return now - at < STALL_WINDOW_MS; });
    stalls.push(now);
    if (!settings.protect || degraded || stalls.length < STALLS_TO_DOWNGRADE || effective() === 'aac') return false;
    degraded = true;
    emit();
    return true;
  }

  // Un HEAD hace que Navidrome transcodifique y guarde la siguiente canción en su
  // caché sin enviar audio: llega lista y admite saltar dentro de ella.
  function warm(key, url) {
    if (warmed[key] || !root.fetch) return;
    warmed[key] = true;
    root.fetch(url, { method: 'HEAD' }).catch(function () { delete warmed[key]; });
  }

  function update(changes) {
    changes = changes || {};
    if (changes.mode !== undefined && ['max', 'aac', 'auto'].indexOf(changes.mode) >= 0) {
      settings.mode = changes.mode;
      degraded = false;
      stalls = [];
    }
    if (changes.bitrate !== undefined && BITRATES.indexOf(Number(changes.bitrate)) >= 0) {
      settings.bitrate = Number(changes.bitrate);
    }
    if (changes.protect !== undefined) {
      settings.protect = Boolean(changes.protect);
      degraded = false;
    }
    if (changes.preload !== undefined) settings.preload = Boolean(changes.preload);
    if (changes.lyricsWifi !== undefined) settings.lyricsWifi = Boolean(changes.lyricsWifi);
    if (changes.downloadMode === 'max' || changes.downloadMode === 'aac') settings.downloadMode = changes.downloadMode;
    if (changes.downloadWifi !== undefined) settings.downloadWifi = Boolean(changes.downloadWifi);
    save();
    emit();
    return refresh();
  }

  // Letras de internet: siempre, o solo en una red sin límite de datos.
  function lyricsOnline() {
    return Promise.resolve(!settings.lyricsWifi || currentNetwork() === 'unmetered');
  }

  function getState() {
    return {
      mode: settings.mode,
      bitrate: settings.bitrate,
      protect: settings.protect,
      preload: settings.preload,
      lyricsWifi: settings.lyricsWifi,
      downloadMode: settings.downloadMode,
      downloadWifi: settings.downloadWifi,
      network: network,
      degraded: degraded,
      effective: effective()
    };
  }

  var service = {
    BITRATES: BITRATES,
    getState: getState,
    lyricsOnline: lyricsOnline,
    effective: effective,
    sources: sources,
    setOutput: function (value) { output = value || ''; },
    getOutput: function () { return output; },
    update: update,
    refresh: refresh,
    reportStall: reportStall,
    warm: warm,
    subscribe: function (listener) {
      listeners.push(listener);
      return function () {
        listeners = listeners.filter(function (candidate) { return candidate !== listener; });
      };
    }
  };

  if (root.SonarisAndroid && root.SonarisAndroid.onNetwork) root.SonarisAndroid.onNetwork(setNetwork);

  root.SonarisQuality = service;
  if (typeof module !== 'undefined' && module.exports) module.exports = service;
})(typeof globalThis !== 'undefined' ? globalThis : this);
