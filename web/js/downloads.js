(function (root) {
  'use strict';

  // Música descargada para escuchar sin conexión. Aquí se decide qué se guarda;
  // Android (Downloads.kt) solo baja, lista y borra archivos.
  //
  // Cada cuenta tiene sus grupos: un álbum, una playlist o las canciones sueltas.
  // Una canción se borra cuando ningún grupo la contiene.

  var PREFIX = 'sonaris-kv.android.downloads.v1.';
  var SCROBBLES = 'sonaris-kv.android.scrobbles.v1.';
  var SINGLES = 'songs';
  var MAX_SCROBBLES = 500;
  var ORIGIN = 'http://127.0.0.1:38765/offline/';
  var FIELDS = ['id', 'title', 'artist', 'artists', 'album', 'artistId', 'albumId', 'coverArt',
    'duration', 'suffix', 'bitRate', 'bitDepth', 'samplingRate', 'version', 'starred', 'genre', 'year'];

  function safe(text) {
    return String(text).replace(/[^A-Za-z0-9-]/g, function (character) {
      return '_' + character.charCodeAt(0).toString(16) + '_';
    });
  }

  // Cada servidor y usuario guarda sus archivos aparte (FNV-1a, no es un secreto).
  function accountId(server, username) {
    var text = String(server).replace(/\/+$/, '') + '|' + String(username).toLowerCase();
    var hash = 2166136261;
    for (var index = 0; index < text.length; index += 1) {
      hash = Math.imul(hash ^ text.charCodeAt(index), 16777619) >>> 0;
    }
    return 'u' + hash.toString(36);
  }

  function create(options) {
    var bridge = options.bridge;
    var storage = options.storage;
    var quality = options.quality;
    var canPlayType = options.canPlayType || function () { return 'probably'; };
    var api = null;
    var account = '';
    var folder = '';
    var data = { songs: {}, groups: {} };
    var files = {};
    var queued = {};
    var failed = {};
    var waiting = '';
    var current = '';
    var listeners = [];
    var flushing = false;
    var names = {};

    function emit(change) {
      listeners.forEach(function (listener) { listener(change || {}); });
    }

    function audioName(id) {
      var name = account + '-a-' + safe(id);
      names[name] = String(id);
      return name;
    }
    function coverName(id) { return account + '-i-' + safe(id); }
    function coverId(track) { return track.coverArt || track.albumId || ''; }

    function read(key, fallback) {
      try {
        return JSON.parse(storage.getItem(key)) || fallback;
      } catch (error) {
        return fallback;
      }
    }

    function save() {
      try {
        storage.setItem(PREFIX + account, JSON.stringify(data));
        return true;
      } catch (error) {
        return false;
      }
    }

    function refreshFiles() {
      try {
        files = JSON.parse(bridge.downloadedFiles()) || {};
      } catch (error) {
        files = {};
      }
    }

    // Las carátulas descargadas sustituyen a las del servidor; si fallan, se piden a él.
    function useLocalCovers(target) {
      if (target.remoteCoverUrl || !target.coverUrl) return;
      var remote = target.coverUrl;
      target.remoteCoverUrl = function (id, size, force) { return remote.call(target, id, size, force); };
      target.coverUrl = function (id, size, force) {
        // La tele no puede leer los archivos del móvil.
        var tele = quality.getOutput && quality.getOutput() === 'tele';
        var local = !force && !tele && api === target && coverFor(id);
        return local || remote.call(target, id, size, force);
      };
    }

    function open(connected) {
      api = connected;
      useLocalCovers(api);
      account = accountId(api.serverUrl, api.username);
      folder = bridge.downloadFolder();
      var saved = read(PREFIX + account, null);
      data = saved && saved.songs && saved.groups ? saved : { songs: {}, groups: {} };
      queued = {};
      failed = {};
      waiting = '';
      current = '';
      refreshFiles();
      wantedIds().forEach(audioName);
      removeOrphans();
      resume();
      emit();
    }

    // Archivos que ya no figuran en la lista (app cerrada a medio guardar) ocuparían sitio sin verse.
    function removeOrphans() {
      var known = {};
      wantedIds().forEach(function (id) {
        known[audioName(id)] = true;
        if (data.songs[id] && coverId(data.songs[id].t)) known[coverName(coverId(data.songs[id].t))] = true;
      });
      Object.keys(data.groups).forEach(function (key) {
        if (data.groups[key].coverArt) known[coverName(data.groups[key].coverArt)] = true;
      });
      var gone = Object.keys(files).filter(function (name) {
        return name.indexOf(account + '-') === 0 && !known[name];
      });
      if (!gone.length) return;
      gone.forEach(function (name) { delete files[name]; });
      bridge.deleteDownloads(JSON.stringify(gone));
    }

    // Al cerrar sesión se detiene lo pendiente; lo descargado se conserva.
    function close() {
      if (!api) return;
      var pending = Object.keys(queued);
      if (pending.length) bridge.cancelDownloads(JSON.stringify(pending));
      api = null;
      account = '';
      data = { songs: {}, groups: {} };
      queued = {};
      failed = {};
      emit();
    }

    // El archivo tal como se pide al servidor, con la calidad elegida para descargas.
    function remoteSource(track) {
      return quality.sources(track, canPlayType, quality.getState().downloadMode, true)[0];
    }

    function itemsFor(ids) {
      var items = [];
      var covers = {};
      ids.forEach(function (id) {
        var song = data.songs[id];
        if (!song) return;
        var cover = coverId(song.t);
        if (cover && !files[coverName(cover)] && !queued[coverName(cover)] && !covers[cover]) {
          covers[cover] = true;
          queued[coverName(cover)] = true;
          items.push({ name: coverName(cover), url: api.remoteCoverUrl(cover, 700),
            title: song.t.album || song.t.title || '' });
        }
        var name = audioName(id);
        if (files[name] || queued[name]) return;
        queued[name] = true;
        delete failed[id];
        var source = remoteSource(song.t);
        song.label = source.label;
        items.push({ name: name, url: api.streamUrl(id, source.params), title: song.t.title || 'Canción' });
      });
      return items;
    }

    function send(items) {
      if (!items.length) return;
      bridge.download(JSON.stringify({ wifiOnly: quality.getState().downloadWifi, items: items }));
    }

    function wantedIds() {
      var seen = {};
      Object.keys(data.groups).forEach(function (key) {
        data.groups[key].ids.forEach(function (id) { seen[id] = true; });
      });
      return Object.keys(seen);
    }

    // Lo que falte (descarga interrumpida, app cerrada) se vuelve a pedir.
    function resume() {
      if (!api) return;
      failed = {};
      var items = itemsFor(wantedIds());
      save();
      send(items);
    }

    // Borra las canciones y carátulas que ya no pertenecen a nada.
    function sweep() {
      var wanted = {};
      var covers = {};
      wantedIds().forEach(function (id) { wanted[id] = true; });
      Object.keys(data.groups).forEach(function (key) {
        if (data.groups[key].coverArt) covers[data.groups[key].coverArt] = true;
      });
      var gone = [];
      Object.keys(data.songs).forEach(function (id) {
        if (wanted[id]) {
          covers[coverId(data.songs[id].t)] = true;
          return;
        }
        gone.push(audioName(id));
        delete data.songs[id];
        delete failed[id];
      });
      var prefix = account + '-i-';
      var used = {};
      Object.keys(covers).forEach(function (id) { if (id) used[coverName(id)] = true; });
      Object.keys(files).concat(Object.keys(queued)).forEach(function (name) {
        if (name.indexOf(prefix) === 0 && !used[name] && gone.indexOf(name) < 0) gone.push(name);
      });
      gone.forEach(function (name) {
        delete files[name];
        delete queued[name];
      });
      if (gone.length) bridge.deleteDownloads(JSON.stringify(gone));
    }

    function compact(track) {
      var copy = {};
      FIELDS.forEach(function (name) {
        if (track[name] !== undefined && track[name] !== null) copy[name] = track[name];
      });
      return copy;
    }

    function remember(tracks) {
      return tracks.filter(function (track) { return track && track.id; }).map(function (track) {
        var id = String(track.id);
        var song = data.songs[id] || (data.songs[id] = { label: '' });
        song.t = compact(track);
        return id;
      });
    }

    function groupKey(type, id) { return type === 'song' ? SINGLES : type + ':' + id; }

    // group: { type: 'album'|'playlist'|'song', id, name, subtitle, coverArt }
    function add(group, tracks) {
      if (!api) return false;
      var key = groupKey(group.type, group.id);
      var ids = remember(tracks);
      var entry = data.groups[key] || { ids: [], excluded: [] };
      if (key === SINGLES) {
        entry.type = 'songs';
        entry.name = 'Canciones sueltas';
        ids.forEach(function (id) { if (entry.ids.indexOf(id) < 0) entry.ids.push(id); });
      } else {
        entry.type = group.type;
        entry.id = String(group.id);
        entry.name = group.name || '';
        entry.subtitle = group.subtitle || '';
        entry.coverArt = group.coverArt || (tracks[0] && coverId(tracks[0])) || '';
        entry.ids = ids;
        entry.excluded = [];
      }
      entry.at = Date.now();
      data.groups[key] = entry;
      var items = itemsFor(ids);
      if (entry.coverArt && !files[coverName(entry.coverArt)] && !queued[coverName(entry.coverArt)]) {
        queued[coverName(entry.coverArt)] = true;
        items.unshift({ name: coverName(entry.coverArt), url: api.remoteCoverUrl(entry.coverArt, 700),
          title: entry.name });
      }
      var saved = save();
      send(items);
      emit();
      return saved;
    }

    // La playlist o el álbum cambió en el servidor: la copia lo sigue.
    function refresh(type, id, name, tracks) {
      if (!api) return;
      var key = groupKey(type, id);
      var entry = data.groups[key];
      if (!entry) return;
      var excluded = entry.excluded || [];
      var ids = remember(tracks).filter(function (songId) { return excluded.indexOf(songId) < 0; });
      if (name) entry.name = name;
      if (ids.join('\n') === entry.ids.join('\n')) {
        save();
        return;
      }
      entry.ids = ids;
      sweep();
      var items = itemsFor(ids);
      save();
      send(items);
      emit();
    }

    function removeGroup(key) {
      if (!data.groups[key]) return;
      delete data.groups[key];
      sweep();
      save();
      emit({ removed: true });
    }

    // Quita una canción de todo lo descargado.
    function removeSong(id) {
      id = String(id);
      Object.keys(data.groups).forEach(function (key) {
        var entry = data.groups[key];
        if (entry.ids.indexOf(id) < 0) return;
        entry.ids = entry.ids.filter(function (other) { return other !== id; });
        if (key !== SINGLES && entry.excluded.indexOf(id) < 0) entry.excluded.push(id);
        if (!entry.ids.length) delete data.groups[key];
      });
      sweep();
      save();
      emit({ removed: true });
    }

    function removeAll() {
      var names = Object.keys(files).concat(Object.keys(queued)).filter(function (name) {
        return name.indexOf(account + '-') === 0;
      });
      if (names.length) bridge.deleteDownloads(JSON.stringify(names));
      data = { songs: {}, groups: {} };
      files = {};
      queued = {};
      failed = {};
      save();
      emit({ removed: true });
    }

    // Detiene lo que aún no se ha bajado y olvida esas canciones.
    function forgetPending() {
      Object.keys(data.groups).forEach(function (key) {
        var entry = data.groups[key];
        entry.ids = entry.ids.filter(function (id) {
          if (files[audioName(id)]) return true;
          if (key !== SINGLES) entry.excluded.push(id);
          return false;
        });
        if (!entry.ids.length) delete data.groups[key];
      });
      var pending = Object.keys(queued);
      queued = {};
      failed = {};
      if (pending.length) bridge.cancelDownloads(JSON.stringify(pending));
      sweep();
      save();
      waiting = '';
      current = '';
      emit({ removed: true });
    }

    function state(id) {
      id = String(id);
      if (!data.songs[id]) return 'none';
      var name = audioName(id);
      if (files[name]) return 'done';
      if (failed[id]) return 'failed';
      return queued[name] ? 'queued' : 'none';
    }

    function groupStatus(type, id) {
      var entry = data.groups[groupKey(type, id)];
      var result = { total: 0, done: 0, failed: 0, state: 'none' };
      if (!entry || type === 'song') return result;
      result.total = entry.ids.length;
      entry.ids.forEach(function (songId) {
        var value = state(songId);
        if (value === 'done') result.done += 1;
        else if (value === 'failed') result.failed += 1;
      });
      if (result.done === result.total) result.state = 'done';
      else if (result.done + result.failed === result.total) result.state = 'partial';
      else result.state = 'downloading';
      return result;
    }

    // La copia de una canción como fuente de reproducción, o null.
    function local(track) {
      if (!api || !track || !track.id) return null;
      var song = data.songs[String(track.id)];
      var name = audioName(track.id);
      if (!song || !files[name]) return null;
      return {
        url: folder + name,
        params: { local: files[name] },
        transcoded: false,
        label: 'Descargada' + (song.label ? ' · ' + song.label : '')
      };
    }

    function coverFor(id) {
      return api && id && files[coverName(id)] ? ORIGIN + coverName(id) : null;
    }

    function trackList(ids) {
      return ids.map(function (id) { return data.songs[id] && data.songs[id].t; }).filter(Boolean);
    }

    // Lo más reciente primero; las canciones sueltas, al final.
    function groups() {
      return Object.keys(data.groups).map(function (key) {
        var entry = data.groups[key];
        var size = 0;
        var done = 0;
        entry.ids.forEach(function (id) {
          var bytes = files[audioName(id)];
          if (bytes) {
            size += bytes;
            done += 1;
          }
        });
        return { key: key, type: entry.type, id: entry.id, name: entry.name, subtitle: entry.subtitle || '',
          coverArt: entry.coverArt || '', tracks: trackList(entry.ids), done: done, size: size, at: entry.at };
      }).sort(function (a, b) {
        if ((a.key === SINGLES) !== (b.key === SINGLES)) return a.key === SINGLES ? 1 : -1;
        return b.at - a.at;
      });
    }

    function totals() {
      var result = { songs: 0, size: 0, pending: 0, failed: 0, waiting: waiting, current: current };
      wantedIds().forEach(function (id) {
        var value = state(id);
        if (value === 'done') result.songs += 1;
        else if (value === 'failed') result.failed += 1;
        else if (value === 'queued') result.pending += 1;
      });
      var prefix = account + '-';
      Object.keys(files).forEach(function (name) {
        if (name.indexOf(prefix) === 0) result.size += files[name];
      });
      return result;
    }

    function songOf(name) {
      var id = name.indexOf(account + '-a-') === 0 ? names[name] : '';
      return id && data.songs[id] ? id : '';
    }

    // Avisos de Android.
    function handle(event) {
      if (!api) return;
      if (event.state === 'cancelled') {
        forgetPending();
      } else if (event.state === 'done') {
        if (event.name.indexOf(account + '-') !== 0) return;
        delete queued[event.name];
        files[event.name] = event.size;
        waiting = '';
        var finished = songOf(event.name);
        var audio = event.name.indexOf(account + '-a-') === 0;
        // Terminó justo después de pedir que se borrara.
        if (audio && !finished) {
          delete files[event.name];
          bridge.deleteDownloads(JSON.stringify([event.name]));
          return;
        }
        if (finished) delete failed[finished];
        emit({ done: finished });
      } else if (event.state === 'failed') {
        delete queued[event.name];
        var broken = songOf(event.name);
        if (broken) failed[broken] = event.error || 'No se pudo descargar';
        emit({ failed: broken, error: event.error });
      } else if (event.state === 'waiting') {
        waiting = event.wifi ? 'wifi' : 'network';
        emit();
      } else if (event.state === 'started') {
        waiting = '';
        var id = songOf(event.name);
        current = id ? data.songs[id].t.title || '' : current;
        emit();
      } else if (event.state === 'idle') {
        waiting = '';
        current = '';
        refreshFiles();
        emit();
      }
    }

    // ---- Escuchas de Navidrome hechas sin conexión
    function pendingScrobbles() { return read(SCROBBLES + account, []); }

    function storeScrobbles(list) {
      try {
        if (list.length) storage.setItem(SCROBBLES + account, JSON.stringify(list.slice(-MAX_SCROBBLES)));
        else storage.removeItem(SCROBBLES + account);
      } catch (error) { /* Sin almacenamiento se pierde la escucha, como antes. */ }
    }

    function keepScrobble(id, time) {
      if (!api) return;
      var list = pendingScrobbles();
      list.push({ id: String(id), time: time });
      storeScrobbles(list);
    }

    function flushScrobbles() {
      if (!api || flushing) return Promise.resolve();
      var target = api;
      var owner = account;
      var next = pendingScrobbles()[0];
      if (!next) return Promise.resolve();
      flushing = true;
      function drop() {
        flushing = false;
        if (account !== owner) return Promise.resolve();
        storeScrobbles(pendingScrobbles().slice(1));
        return flushScrobbles();
      }
      return target.scrobble(next.id, next.time, true).then(drop, function (error) {
        // Un rechazo de Navidrome (canción borrada) no mejora reintentando.
        if (error && error.subsonicCode !== undefined) return drop();
        flushing = false;
        return null;
      });
    }

    // El cambio de «Solo con Wi-Fi» vale también para lo que está en cola.
    function applySettings() {
      if (api) bridge.download(JSON.stringify({ wifiOnly: quality.getState().downloadWifi, items: [] }));
    }

    return {
      applySettings: applySettings,
      open: open,
      close: close,
      isOpen: function () { return Boolean(api); },
      add: add,
      refresh: refresh,
      remove: function (type, id) { removeGroup(groupKey(type, id)); },
      removeGroup: removeGroup,
      removeSong: removeSong,
      removeAll: removeAll,
      cancelPending: forgetPending,
      retry: function () { resume(); emit(); },
      state: state,
      has: function (type, id) { return Boolean(data.groups[groupKey(type, id)]); },
      groupStatus: groupStatus,
      groups: groups,
      totals: totals,
      local: local,
      coverFor: coverFor,
      handle: handle,
      keepScrobble: keepScrobble,
      flushScrobbles: flushScrobbles,
      subscribe: function (listener) {
        listeners.push(listener);
        return function () {
          listeners = listeners.filter(function (candidate) { return candidate !== listener; });
        };
      }
    };
  }

  var exported = { create: create, accountId: accountId };

  var android = root.SonarisAndroid;
  if (android && android.bridge && root.SonarisQuality) {
    var service = create({ bridge: android.bridge, storage: root.localStorage, quality: root.SonarisQuality });
    android.onDownload(service.handle);
    exported = service;
    exported.accountId = accountId;
    root.SonarisDownloads = service;
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { create: create, accountId: accountId };
})(typeof globalThis !== 'undefined' ? globalThis : this);
