(function (root) {
  'use strict';

  // Puente con la app Android (SonarisBridge, definido en Bridge.kt).
  //
  // La música no suena en la página: la reproduce ExoPlayer en la parte nativa.
  // createAudio() devuelve un objeto con la misma forma que un <audio>, de modo
  // que el reproductor conserva intacta su lógica de cola, escuchas y reintentos.
  // Cada carga lleva un número (seq): los avisos de una carga anterior se ignoran.

  function createAudio(bridge, info) {
    var listeners = {};
    var counter = 0;
    var seekSent = 0;
    var waiting = [];
    var next = null;
    var adoptable = null;
    var wasPlaying = false;
    var s = {
      seq: 0, url: '', pending: false, adopted: false, startAt: 0, time: 0, duration: NaN,
      paused: true, ended: false, error: null, seeking: false, seekable: false, interrupted: false,
      rate: 1
    };

    function dispatch(name) {
      (listeners[name] || []).slice().forEach(function (listener) { listener(); });
    }

    // Los eventos que un <audio> encola se entregan después de la llamada actual.
    function later(name) { Promise.resolve().then(function () { dispatch(name); }); }

    function settle(errorName) {
      var pending = waiting;
      waiting = [];
      pending.forEach(function (entry) {
        if (!errorName) return entry.resolve();
        var error = new Error('Reproducción interrumpida');
        error.name = errorName;
        entry.reject(error);
      });
    }

    function reset() {
      s.time = 0;
      s.duration = NaN;
      s.ended = false;
      s.error = null;
      s.seeking = false;
      s.seekable = false;
      s.interrupted = false;
      s.startAt = 0;
      wasPlaying = false;
    }

    function describe(url, seq, key, offset, seconds, metadata) {
      metadata = metadata || {};
      return {
        seq: seq, url: url, key: key || '',
        offsetMs: Math.round((offset || 0) * 1000),
        durationMs: Math.round((seconds || 0) * 1000),
        title: metadata.title || '', artist: metadata.artist || '',
        album: metadata.album || '', artwork: metadata.artwork || ''
      };
    }

    function send(autoplay) {
      var item = describe(s.url, s.seq, audio.mediaKey, audio.offset, audio.trackSeconds,
        info ? info() : null);
      item.autoplay = autoplay;
      item.startMs = Math.round(s.startAt * 1000);
      s.pending = false;
      next = null;
      // Quien reproduzca (ExoPlayer o la tele) parte del último salto pedido.
      item.seekAck = seekSent;
      bridge.load(JSON.stringify(item));
    }

    function receive(event) {
      if (event.type === 'transition') {
        // ExoPlayer ya ha pasado a la canción preparada: la página lo trata como
        // un final y, si pide esa misma canción, no se vuelve a cargar.
        if (event.from !== s.seq || s.pending) return;
        var following = next && next.seq === event.seq ? next : { seq: event.seq, key: null };
        next = null;
        s.time = (event.position || 0) / 1000;
        s.ended = true;
        s.paused = true;
        wasPlaying = false;
        adoptable = following;
        dispatch('ended');
        if (adoptable === following) {
          // Nadie la ha pedido (temporizador, cola cambiada): se descarta.
          adoptable = null;
          s.pending = true;
          s.startAt = 0;
          bridge.unload();
        }
        return;
      }
      if (event.seq !== s.seq || s.pending || !s.url) return;
      if (event.type === 'ended') {
        s.time = (event.position || 0) / 1000;
        s.ended = true;
        s.paused = true;
        wasPlaying = false;
        dispatch('ended');
      } else if (event.type === 'error') {
        s.error = { code: event.code };
        s.paused = true;
        wasPlaying = false;
        settle('NotSupportedError');
        dispatch('error');
      } else if (event.type === 'interrupted') {
        // Otra app tomó el audio o se desconectaron los auriculares.
        if (s.paused) return;
        s.paused = true;
        s.interrupted = true;
        wasPlaying = false;
        settle('AbortError');
        dispatch('pause');
      } else if (event.type === 'state') {
        if (event.seekAck < seekSent) return;
        var hadDuration = s.duration > 0;
        s.duration = event.duration > 0 ? event.duration / 1000 : NaN;
        s.seekable = Boolean(event.seekable);
        s.time = (event.position || 0) / 1000;
        if (!hadDuration && s.duration > 0) dispatch('loadedmetadata');
        if (event.ready) {
          s.seeking = false;
          if (event.playWhenReady) settle();
        }
        if (s.paused) {
          dispatch('timeupdate');
          return;
        }
        if (event.playing) {
          if (!wasPlaying) {
            wasPlaying = true;
            dispatch('playing');
          }
          dispatch('timeupdate');
        } else if (event.buffering && wasPlaying) {
          wasPlaying = false;
          if (!s.seeking) dispatch('waiting');
        }
      }
    }

    var level = 1;
    var audio = {
      isNative: true,
      preload: 'none',
      mediaKey: '',
      offset: 0,
      trackSeconds: 0,
      get volume() { return level; },
      set volume(value) {
        if (!isFinite(value) || typeof bridge.connectVolume !== 'function') return;
        level = Math.max(0, Math.min(1, value));
        bridge.connectVolume(level);
      },
      receive: receive,
      addEventListener: function (name, listener) {
        (listeners[name] || (listeners[name] = [])).push(listener);
      },
      canPlayType: function () { return 'probably'; },
      get src() { return s.url; },
      set src(url) {
        var claimed = adoptable && adoptable.key && adoptable.key === audio.mediaKey ? adoptable : null;
        adoptable = null;
        settle('AbortError');
        reset();
        // Una canción nueva suena siempre a velocidad normal.
        if (s.rate !== 1) audio.playbackRate = 1;
        s.url = String(url);
        if (claimed) {
          s.seq = claimed.seq;
          s.pending = false;
          s.adopted = true;
          s.paused = false;
        } else {
          s.seq = ++counter;
          s.pending = true;
          s.adopted = false;
          s.paused = true;
        }
      },
      // Ritmo acelera o frena un poco al invitado hasta alcanzar al anfitrión.
      get playbackRate() { return s.rate; },
      set playbackRate(value) {
        var rate = Math.max(0.9, Math.min(1.1, Number(value) || 1));
        if (rate === s.rate) return;
        s.rate = rate;
        if (typeof bridge.speed === 'function') bridge.speed(rate);
      },
      get currentTime() { return s.time; },
      set currentTime(value) {
        s.time = Math.max(0, Number(value) || 0);
        s.ended = false;
        if (s.pending) {
          s.startAt = s.time;
          return;
        }
        s.seeking = true;
        seekSent += 1;
        bridge.seek(Math.round(s.time * 1000), seekSent);
      },
      get duration() { return s.duration; },
      get paused() { return s.paused; },
      get ended() { return s.ended; },
      get error() { return s.error; },
      get seeking() { return s.seeking; },
      get interrupted() { return s.interrupted; },
      get seekable() {
        var end = s.seekable && s.duration > 0 ? s.duration : 0;
        return {
          length: end ? 1 : 0,
          start: function () { return 0; },
          end: function () { return end; }
        };
      },
      play: function () {
        if (!s.url) return Promise.resolve();
        s.paused = false;
        s.interrupted = false;
        if (s.adopted) {
          s.adopted = false;
          wasPlaying = true;
          bridge.play();
          later('playing');
          return Promise.resolve();
        }
        var promise = new Promise(function (resolve, reject) {
          waiting.push({ resolve: resolve, reject: reject });
        });
        if (s.pending) {
          send(true);
        } else {
          if (s.ended) audio.currentTime = 0;
          bridge.play();
        }
        return promise;
      },
      pause: function () {
        if (s.paused) return;
        s.paused = true;
        s.adopted = false;
        wasPlaying = false;
        if (!s.pending) bridge.pause();
        settle('AbortError');
        later('pause');
      },
      load: function () {
        if (s.adopted) {
          // Ya está cargada y sonando, pero se pidió en pausa.
          s.adopted = false;
          s.paused = true;
          bridge.pause();
        } else if (s.pending && s.url) {
          send(false);
        }
      },
      removeAttribute: function (name) {
        if (name !== 'src') return;
        settle('AbortError');
        reset();
        adoptable = null;
        next = null;
        s.url = '';
        s.pending = false;
        s.adopted = false;
        s.paused = true;
        s.seq = ++counter;
        bridge.unload();
      },
      // Próximas canciones ([{ key, url }]) que Android debe tener descargadas.
      prefetch: function (items) { bridge.preload(JSON.stringify(items)); },
      holdPrefetch: function (milliseconds) { bridge.holdPreload(milliseconds); },
      // Canción que ExoPlayer debe encadenar sin pausa; null para ninguna.
      setNext: function (item) {
        if (adoptable || s.pending || !s.url) return;
        if (!item) {
          if (!next) return;
          next = null;
          bridge.setNext('');
          return;
        }
        if (next && next.key === item.key) return;
        next = { seq: ++counter, key: item.key };
        bridge.setNext(JSON.stringify(describe(item.url, next.seq, item.key, 0, item.seconds, item.metadata)));
      }
    };
    return audio;
  }

  // Reparte las órdenes a la salida activa. Al cambiar, la anterior se vacía.
  function createRouter(local) {
    var current = local;
    return {
      use: function (output) {
        var wanted = output || local;
        if (wanted === current) return;
        current.unload();
        current = wanted;
      },
      remote: function () { return current !== local; },
      load: function (json) { current.load(json); },
      setNext: function (json) { current.setNext(json); },
      // La tele pide el audio por su cuenta: solo se descarga para el móvil.
      preload: function (json) { if (current === local) local.preload(json); },
      holdPreload: function (milliseconds) { if (current === local) local.holdPreload(milliseconds); },
      connectVolume: function (level) {
        if (current === local && typeof local.connectVolume === 'function') local.connectVolume(level);
      },
      play: function () { current.play(); },
      pause: function () { current.pause(); },
      seek: function (positionMs, ack) { current.seek(positionMs, ack); },
      speed: function (rate) { if (typeof current.speed === 'function') current.speed(rate); },
      unload: function () { current.unload(); }
    };
  }

  var api = { createAudio: createAudio, createRouter: createRouter };

  if (root.SonarisBridge) {
    var bridge = root.SonarisBridge;
    var networkListeners = [];
    var downloadListeners = [];
    // La salida puede ser ExoPlayer (el puente) o una tele (tv-link.js).
    var router = createRouter(bridge);
    var audio = createAudio(router, function () {
      return root.SonarisMediaSession ? root.SonarisMediaSession.info() : null;
    });

    // Márgenes de la barra de estado y de navegación (Android dibuja a pantalla completa).
    var applyInsets = function (insets) {
      var style = root.document.documentElement.style;
      style.setProperty('--safe-top', insets.top + 'px');
      style.setProperty('--safe-bottom', insets.bottom + 'px');
      style.setProperty('--side', Math.max(16, insets.left, insets.right) + 'px');
    };
    applyInsets(JSON.parse(bridge.insets()));

    api.audio = audio;
    api.setOutput = router.use;
    api.tvActive = router.remote;
    api.tvEvent = function (event) { if (router.remote()) audio.receive(event); };
    api.bridge = bridge;
    api.network = function () { return bridge.network(); };
    api.onNetwork = function (listener) { networkListeners.push(listener); };
    api.version = function () { return bridge.version(); };
    api.onDownload = function (listener) { downloadListeners.push(listener); };
    // Imágenes PNG en base64: el menú de compartir de Android o la galería.
    api.shareImage = function (data, name) { bridge.shareImage(data, name); };
    api.saveImage = function (data, name) { return Boolean(bridge.saveImage(data, name)); };
    var tvSearch = null;
    api.findTvs = function (address) {
      return new Promise(function (resolve) {
        tvSearch = resolve;
        bridge.findTvs(address || '');
      });
    };
    api.receive = function (event) {
      if (event.type === 'tvs') {
        if (tvSearch) tvSearch(event);
        tvSearch = null;
      } else if (event.type === 'download') {
        downloadListeners.forEach(function (listener) { listener(event); });
      } else if (event.type === 'command') {
        if (root.SonarisMediaSession) root.SonarisMediaSession.command(event.name, event.value);
      } else if (event.type === 'network') {
        networkListeners.forEach(function (listener) { listener(event.value); });
      } else if (event.type === 'insets') {
        applyInsets(event);
      } else if (event.type === 'keyboard') {
        var active = root.document.activeElement;
        if (!event.open && active && active.blur && active.matches('input, textarea')) active.blur();
      } else if (event.type === 'back') {
        if (root.SonarisShell) root.SonarisShell.back();
      } else if (!router.remote()) {
        audio.receive(event);
      }
    };

    // El portapapeles web no siempre está disponible dentro de un WebView.
    try {
      Object.defineProperty(root.navigator, 'clipboard', {
        configurable: true,
        value: { writeText: function (text) { bridge.copy(String(text)); return Promise.resolve(); } }
      });
    } catch (error) { /* Queda el portapapeles del navegador. */ }
  }

  root.SonarisAndroid = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
