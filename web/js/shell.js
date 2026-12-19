(function (root) {
  'use strict';

  // Todo lo propio del móvil: reproductor a pantalla completa, hojas inferiores,
  // gestos, temporizador y actualizaciones.
  var player = root.SonarisKVPlayer;
  var timer = player.sleepTimer;
  function byId(id) { return document.getElementById(id); }

  var appShell = byId('app-shell');
  var libraryView = byId('library-view');
  var bottomNav = byId('bottom-nav');
  var fullPlayer = byId('full-player');
  var backButton = byId('back-button');
  var toastElement = byId('app-toast');
  var toastTimer = null;
  var countdown = null;
  var storiesElement = null;
  var backEnabled = null;
  var lastQuality = root.SonarisQuality.effective();

  function node(tag, className, text) {
    var element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function toast(text) {
    if (toastTimer !== null) root.clearTimeout(toastTimer);
    toastElement.textContent = text;
    toastElement.hidden = false;
    toastElement.classList.add('is-visible');
    toastTimer = root.setTimeout(function () {
      toastElement.classList.remove('is-visible');
      toastElement.hidden = true;
    }, 3500);
  }

  // ---- Hojas inferiores
  function closeSheets() {
    Array.prototype.forEach.call(document.querySelectorAll('.sheet'), function (sheet) { sheet.hidden = true; });
  }
  function openSheet(id) {
    closeSheets();
    byId(id).hidden = false;
  }
  function actions(title, list) {
    var items = byId('action-sheet-items');
    byId('action-sheet-title').textContent = title;
    items.textContent = '';
    list.forEach(function (action) {
      var button = node('button', 'sheet-item' + (action.active ? ' is-active' : ''), action.label);
      button.type = 'button';
      button.disabled = Boolean(action.disabled);
      button.addEventListener('click', function () {
        closeSheets();
        action.run();
      });
      items.appendChild(button);
    });
    openSheet('action-sheet');
  }

  // El menú de una canción pulsa los botones (ocultos) de su fila.
  function trackActions(row, track) {
    var list = [];
    function proxy(selector, label) {
      var target = row.querySelector(selector);
      if (!target || target.hidden) return;
      list.push({ label: label || target.getAttribute('aria-label').split(':')[0], disabled: target.disabled,
        run: function () { target.click(); } });
    }
    proxy('.track-play', 'Reproducir');
    proxy('.track-play-next', 'Reproducir a continuación');
    proxy('.track-queue:not(.track-play-next):not(.track-add-playlist):not(.track-remove):not(.track-download)',
      'Añadir a la cola');
    proxy('.track-add-playlist', 'Añadir a una playlist');
    var favorite = row.querySelector('.track-favorite');
    if (favorite) {
      list.push({ label: favorite.getAttribute('aria-pressed') === 'true' ? 'Quitar de favoritos' :
        'Añadir a favoritos', run: function () { favorite.click(); } });
    }
    proxy('.track-download');
    if (root.SonarisCode && root.SonarisCode.valid('s', track)) {
      list.push({ label: 'Código Sonaris', run: function () { root.SonarisCode.show('s', track); } });
    }
    proxy('.track-remove', 'Quitar de la playlist');
    proxy('button.track-artist', 'Ir al artista: ' + (track.artist || ''));
    proxy('button.track-album', 'Ir al álbum: ' + (track.album || ''));
    actions(track.title || 'Canción', list);
  }

  // ---- Reproductor a pantalla completa
  function setPane(pane) {
    fullPlayer.setAttribute('data-pane', pane);
    byId('queue-panel').hidden = false;
    Array.prototype.forEach.call(document.querySelectorAll('[data-pane-button]'), function (button) {
      var name = button.getAttribute('data-pane-button');
      button.setAttribute('aria-pressed', String(name === pane || (name === 'lyrics' && pane === 'full')));
    });
    player.scrollToLyric();
  }
  function openPlayer() {
    if (!player.getCurrentTrack()) return;
    fullPlayer.hidden = false;
    fullPlayer.style.transform = '';
    document.body.classList.add('player-open');
    // Siempre se abre con la portada y los versos.
    setPane('lyrics');
  }
  function closePlayer() {
    fullPlayer.hidden = true;
    document.body.classList.remove('player-open');
  }

  // ---- Compartir un fragmento de la letra
  function shareLyrics() {
    var state = player.getLyricsState();
    var track = state.track;
    var verses = root.SonarisLyricShare.linesFrom(state);
    if (!track || !verses.lines.length) {
      toast(state.status === 'loading' ? 'La letra aún se está cargando' : 'Esta canción no tiene letra para compartir');
      return;
    }
    // Un parámetro propio evita reutilizar una copia de la portada pedida sin CORS.
    var cover = byId('full-player-cover').getAttribute('src') || '';
    if (/^https?:.*?/.test(cover)) cover += '&card=1';
    root.SonarisLyricShare.open({
      lines: verses.lines, active: verses.active, title: track.title, artist: track.artist,
      coverUrl: cover, logoUrl: 'assets/sonaris-logo.png'
    });
  }

  // ---- Temporizador
  function paintTimer() {
    if (!timer) return;
    var state = timer.getState();
    var text = state.endOfTrack ? 'fin' : state.deadline ? root.SonarisSleepTimer.format(state.remainingMs) : '';
    Array.prototype.forEach.call(document.querySelectorAll('.timer-left'), function (label) {
      label.textContent = text;
      label.hidden = !text;
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-timer-open]'), function (button) {
      button.classList.toggle('is-active', state.active);
    });
    byId('timer-status').textContent = state.endOfTrack ? 'Se detendrá al terminar esta canción.' :
      state.deadline ? 'Quedan ' + text + '.' : 'Elige cuánto tiempo quieres seguir escuchando.';
    byId('timer-cancel').hidden = !state.active;
  }
  // El reloj visible solo corre con la app delante: así no gasta batería.
  function runCountdown() {
    if (countdown !== null) root.clearInterval(countdown);
    countdown = null;
    if (!timer || !timer.getState().deadline || document.hidden) return;
    countdown = root.setInterval(function () {
      timer.check();
      paintTimer();
    }, 1000);
  }
  function openTimer() {
    paintTimer();
    openSheet('timer-sheet');
  }
  function startTimer(minutes) {
    if (!timer.start(minutes)) {
      toast('Escribe entre 1 y ' + timer.MAX_MINUTES + ' minutos');
      return;
    }
    closeSheets();
    toast('La música se detendrá en ' + Math.round(minutes) + ' min');
  }

  // ---- Wrapped: la banda sonora usa un <audio> propio de la página
  function storiesAudio() {
    if (!storiesElement) storiesElement = new root.Audio();
    return storiesElement;
  }

  // ---- Gesto «atrás» de Android: cierra lo que esté más arriba.
  function visible(selector) {
    return document.querySelector(selector + ':not([hidden])');
  }
  function currentLayer() {
    if (root.SonarisCode && root.SonarisCode.isOpen()) return root.SonarisCode.close;
    if (document.querySelector('.wx')) {
      return function () {
        root.dispatchEvent(new root.KeyboardEvent('keydown', { key: 'Escape' }));
      };
    }
    var tool = document.querySelector('.tool-panel .overlay-heading button');
    if (tool) return function () { tool.click(); };
    if (visible('.sheet')) return closeSheets;
    if (root.SonarisLyricShare.isOpen()) return root.SonarisLyricShare.back;
    // Ventanas de playlist: cada una se cierra con su propio botón.
    var overlay = visible('#playlist-delete-confirm') || visible('#playlist-editor') || visible('#playlist-picker');
    if (overlay) {
      var cancel = overlay.querySelector('.overlay-heading button');
      return function () { cancel.click(); };
    }
    if (!fullPlayer.hidden) {
      var pane = fullPlayer.getAttribute('data-pane');
      if (pane === 'queue' || pane === 'full') return function () { setPane('lyrics'); };
      return closePlayer;
    }
    if (libraryView.hidden) return null;
    if (!backButton.hidden) return function () { backButton.click(); };
    var home = document.querySelector('#bottom-nav [data-nav="home"]');
    if (!bottomNav.hidden && !home.classList.contains('is-active')) return function () { home.click(); };
    return null;
  }
  // Sin nada que cerrar, Android se encarga: vuelve al inicio y la música sigue.
  function updateBack() {
    var enabled = Boolean(currentLayer());
    var bridge = root.SonarisAndroid && root.SonarisAndroid.bridge;
    if (!bridge || enabled === backEnabled) return;
    backEnabled = enabled;
    bridge.setBackEnabled(enabled);
  }
  function back() {
    var close = currentLayer();
    if (close) close();
    updateBack();
  }
  if (root.MutationObserver) {
    new root.MutationObserver(updateBack).observe(document.body,
      { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'class', 'data-pane'] });
  }

  // ---- Estado general
  function connected() {
    bottomNav.hidden = false;
    document.body.classList.add('is-connected');
  }
  function disconnected() {
    if (root.SonarisTvLink) root.SonarisTvLink.disconnect();
    bottomNav.hidden = true;
    document.body.classList.remove('is-connected');
    closeSheets();
    root.SonarisLyricShare.close();
    closePlayer();
  }

  function updateBadge() {
    var pending = ['social', 'ritmo'].some(function (section) {
      return document.querySelector('.tab[data-section="' + section + '"]').hasAttribute('data-badge');
    });
    byId('more-open').classList.toggle('has-badge', pending);
  }
  if (root.MutationObserver) {
    new root.MutationObserver(updateBadge).observe(byId('more-sheet'),
      { subtree: true, attributes: true, attributeFilter: ['data-badge'] });
  }

  // ---- Gestos
  var touch = null;
  document.addEventListener('touchstart', function (event) {
    var point = event.touches[0];
    touch = event.touches.length === 1 ? { x: point.clientX, y: point.clientY, target: event.target } : null;
  }, { passive: true });
  document.addEventListener('touchend', function (event) {
    if (!touch) return;
    var point = event.changedTouches[0];
    var dx = point.clientX - touch.x;
    var dy = point.clientY - touch.y;
    var target = touch.target;
    touch = null;
    if (!target.closest || target.closest('input, select, textarea, .sheet, .overlay-panel, .wx, .lyric-share')) return;
    var horizontal = Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 1.6;
    if (!fullPlayer.hidden) {
      // Deslizar hacia abajo cierra, salvo donde hay texto que desplazar: la cola o la letra completa.
      var scrollable = fullPlayer.getAttribute('data-pane') === 'full' ? '.full-pane-lyrics' : '.full-pane-queue';
      if (dy > 90 && dy > Math.abs(dx) * 1.5 && !target.closest(scrollable)) closePlayer();
      return;
    }
    if (horizontal && target.closest('#player-bar')) {
      if (dx < 0) player.next();
      else player.previous();
    }
  }, { passive: true });

  // ---- Toques delegados
  document.addEventListener('click', function (event) {
    var target = event.target;
    if (!target.closest) return;
    if (target.classList.contains('sheet') || target.closest('[data-sheet-close]')) closeSheets();
    if (target.closest('[data-timer-open]')) openTimer();
    if (target.closest('[data-tv-open]')) {
      openSheet('tv-sheet');
      root.SonarisTvLink.opened();
    }
    if (target.closest('#more-sheet .tab')) closeSheets();
    var row = target.closest('.track-row');
    if (row && !target.closest('button, a, input')) {
      var title = row.querySelector('.track-title-link');
      if (title) title.click();
    }
    var bar = target.closest('#player-bar');
    if (bar && !target.closest('button, input, #player-cover, #player-title')) openPlayer();
    if (target.closest('.queue-row .queue-track-cover, .queue-row .queue-track-info')) jumpTo(target.closest('.queue-row'));
  }, true);

  function jumpTo(row) {
    var rows = Array.prototype.slice.call(row.parentNode.querySelectorAll('.queue-row'));
    player.jumpTo(Math.max(0, player.getQueue().index) + rows.indexOf(row));
  }

  byId('more-open').addEventListener('click', function () { openSheet('more-sheet'); });
  byId('full-player-close').addEventListener('click', closePlayer);
  byId('full-more').addEventListener('click', function () {
    var track = player.getCurrentTrack();
    if (!track) return;
    var list = [];
    if (track.artistId) list.push({ label: 'Ir al artista', run: function () { byId('full-player-artist').click(); } });
    if (track.albumId) list.push({ label: 'Ir al álbum', run: function () { byId('full-player-album').click(); } });
    var download = root.SonarisDownloadsMenu && root.SonarisDownloadsMenu(track);
    if (download) list.push(download);
    list.push({ label: 'Temporizador de apagado', run: openTimer });
    list.push({ label: 'Compartir fragmento de letra', run: shareLyrics });
    actions(track.title || 'Canción', list);
  });
  Array.prototype.forEach.call(document.querySelectorAll('[data-pane-button]'), function (button) {
    button.addEventListener('click', function () {
      var pane = button.getAttribute('data-pane-button');
      var current = fullPlayer.getAttribute('data-pane');
      // «Letra» quita o pone los versos; al cerrar la cola se vuelve a la vista inicial.
      setPane(current !== pane ? pane : pane === 'lyrics' ? 'art' : 'lyrics');
    });
  });
  // Tocar los versos abre la letra completa (sin saltar todavía a ese punto).
  fullPlayer.querySelector('.full-pane-lyrics').addEventListener('click', function (event) {
    if (fullPlayer.getAttribute('data-pane') !== 'lyrics') return;
    event.stopPropagation();
    setPane('full');
  }, true);
  byId('quality-open').addEventListener('click', function () {
    var state = root.SonarisQuality.getState();
    function option(mode, label) {
      return { label: label, active: state.mode === mode, run: function () {
        root.SonarisQuality.update({ mode: mode }).then(function () { player.applyQuality(); });
        player.applyQuality();
      } };
    }
    actions('Calidad de audio', [
      option('max', state.degraded && state.mode === 'max' ?
        'Máxima (ahora en AAC por cortes: toca para volver)' : 'Máxima (original)'),
      option('aac', 'AAC ' + state.bitrate + ' kbps (ahorro de datos)'),
      option('auto', 'Automática (original con Wi-Fi, AAC con datos)')
    ]);
  });
  Array.prototype.forEach.call(document.querySelectorAll('[data-minutes]'), function (button) {
    button.addEventListener('click', function () { startTimer(Number(button.getAttribute('data-minutes'))); });
  });
  byId('timer-form').addEventListener('submit', function (event) {
    event.preventDefault();
    startTimer(Number(byId('timer-minutes').value));
  });
  byId('timer-end-track').addEventListener('click', function () {
    timer.startEndOfTrack();
    closeSheets();
    toast('La música se detendrá al terminar la canción');
  });
  byId('timer-cancel').addEventListener('click', function () {
    timer.cancel();
    closeSheets();
    toast('Temporizador cancelado');
  });
  byId('search-form').addEventListener('submit', function () { byId('search-query').blur(); });

  if (timer) {
    var firedAt = 0;
    timer.subscribe(function (state) {
      paintTimer();
      runCountdown();
      if (state.firedAt > firedAt) {
        firedAt = state.firedAt;
        toast('Temporizador: reproducción detenida');
      }
    });
    ['pageshow', 'focus'].forEach(function (name) {
      root.addEventListener(name, function () { timer.check(); });
    });
    document.addEventListener('visibilitychange', function () {
      timer.check();
      paintTimer();
      runCountdown();
    });
  }

  // Aquí solo se avisa. El aviso espera a que el reproductor haya reaccionado:
  // a mano se cambia al momento; la red detectada sola, en la próxima canción.
  root.SonarisQuality.subscribe(function (state) {
    if (state.effective === lastQuality) return;
    lastQuality = state.effective;
    if (player.getCurrentTrack() && !document.hidden) {
      root.setTimeout(function () {
        toast((state.effective === 'max' ? 'Máxima calidad' : 'AAC') +
          (player.qualityPending() ? ' desde la próxima canción' : ' activada'));
      }, 0);
    }
  });

  // Con el teclado abierto la barra inferior estorba.
  document.addEventListener('focusin', function (event) {
    if (event.target.matches('input:not([type="range"]), textarea')) document.body.classList.add('keyboard');
  });
  document.addEventListener('focusout', function () { document.body.classList.remove('keyboard'); });

  appShell.classList.add('is-ready');
  updateBack();

  root.SonarisShell = {
    toast: toast,
    trackActions: trackActions,
    actions: actions,
    openPlayer: openPlayer,
    closePlayer: closePlayer,
    openTimer: openTimer,
    storiesAudio: storiesAudio,
    back: back,
    connected: connected,
    disconnected: disconnected
  };
  if (!libraryView.hidden) connected();
})(typeof globalThis !== 'undefined' ? globalThis : this);
