(function (root) {
  'use strict';

  var host = null;
  var context = null;
  var unsubscribe = null;

  function node(tag, className, text) {
    var element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function card(title) {
    var section = node('section', 'settings-card');
    section.appendChild(node('h2', '', title));
    host.appendChild(section);
    return section;
  }

  function button(parent, label, run, className) {
    var element = node('button', className || 'settings-button', label);
    element.type = 'button';
    element.addEventListener('click', run);
    parent.appendChild(element);
    return element;
  }

  function choice(parent, label, detail, selected, run) {
    var element = button(parent, '', run, 'settings-choice' + (selected ? ' is-active' : ''));
    element.setAttribute('aria-pressed', String(selected));
    element.appendChild(node('strong', '', label));
    element.appendChild(node('small', '', detail));
  }

  // Cambiar la calidad a mano se aplica también a la canción que suena.
  function change(changes) {
    root.SonarisQuality.update(changes).then(function () { root.SonarisKVPlayer.applyQuality(); });
    root.SonarisKVPlayer.applyQuality();
  }

  function networkText(state) {
    if (state.network === 'unmetered') return 'Ahora: red sin límite de datos (Wi-Fi) → máxima calidad.';
    if (state.network === 'metered') return 'Ahora: datos móviles o red limitada → AAC.';
    if (state.network === 'none') return 'Sin conexión.';
    return 'No se puede identificar la red: se usa AAC.';
  }

  function renderQuality() {
    var state = root.SonarisQuality.getState();
    var section = card('Calidad de audio');
    choice(section, 'Máxima (original)', 'El archivo tal cual: FLAC, ALAC, MP3… sin recomprimir.',
      state.mode === 'max', function () { change({ mode: 'max' }); });
    choice(section, 'AAC (ahorro de datos)', 'Para datos móviles o mala cobertura. Lo convierte Navidrome al vuelo.',
      state.mode === 'aac', function () { change({ mode: 'aac' }); });
    choice(section, 'Automática',
      'Original con Wi-Fi y AAC con datos móviles.',
      state.mode === 'auto', function () { change({ mode: 'auto' }); });

    var label = node('label', 'settings-row', 'Calidad AAC');
    var select = node('select');
    root.SonarisQuality.BITRATES.forEach(function (value) {
      var option = node('option', '', value + ' kbps');
      option.value = String(value);
      option.selected = value === state.bitrate;
      select.appendChild(option);
    });
    select.addEventListener('change', function () { change({ bitrate: Number(select.value) }); });
    label.appendChild(select);
    section.appendChild(label);

    var protect = button(section, '', function () { change({ protect: !state.protect }); },
      'settings-choice' + (state.protect ? ' is-active' : ''));
    protect.setAttribute('aria-pressed', String(state.protect));
    protect.appendChild(node('strong', '', 'Bajar a AAC si hay cortes: ' + (state.protect ? 'sí' : 'no')));
    protect.appendChild(node('small', '', 'Tres cortes en un minuto bajan la calidad hasta cambiar de red.'));

    var ahead = button(section, '', function () { change({ preload: !state.preload }); },
      'settings-choice' + (state.preload ? ' is-active' : ''));
    ahead.setAttribute('aria-pressed', String(state.preload));
    ahead.appendChild(node('strong', '', 'Precargar las 3 siguientes: ' + (state.preload ? 'sí' : 'no')));
    ahead.appendChild(node('small', '',
      'Sigue sonando si la conexión falla un rato. Gasta datos aunque luego saltes canciones.'));

    if (state.mode === 'auto') section.appendChild(node('p', 'settings-status', networkText(state)));
  }

  function paint() {
    if (!host || !host.classList.contains('is-settings')) return;
    var scroll = root.pageYOffset;
    host.textContent = '';
    renderQuality();

    var playback = card('Reproducción');
    button(playback, 'Temporizador de apagado', function () { root.SonarisShell.openTimer(); });

    var account = card('Cuenta');
    account.appendChild(node('p', 'settings-note', context.username + ' · ' + context.serverUrl));
    button(account, 'Cerrar sesión', context.logout, 'settings-button is-danger');

    var app = card('Aplicación');
    var version = root.SonarisAndroid && root.SonarisAndroid.version ? root.SonarisAndroid.version() : '';
    app.appendChild(node('p', 'settings-note', 'Sonaris KV para Android' + (version ? ' ' + version : '') +
      '. Las versiones nuevas se publican como APK en las releases de GitHub.'));
    button(app, 'Borrar letras guardadas', function () {
      try { root.localStorage.removeItem('sonaris-kv-lyrics-v1'); } catch (error) { /* Opcional. */ }
      root.SonarisShell.toast('Letras guardadas borradas');
    });
    root.scrollTo(0, scroll);
  }

  function render(items, options) {
    host = items;
    context = options;
    if (!unsubscribe) unsubscribe = root.SonarisQuality.subscribe(function () { paint(); });
    paint();
    root.SonarisQuality.refresh();
  }

  root.SonarisSettingsView = { render: render };
})(typeof globalThis !== 'undefined' ? globalThis : this);
