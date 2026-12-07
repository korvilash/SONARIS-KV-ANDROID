(function (root) {
  'use strict';

  // Enviar la música a una tele Samsung de la misma Wi-Fi (canal Smart View, puerto
  // 8001). El móvil sigue mandando: la cola, las escuchas de Listen y el contador de
  // Navidrome son suyos. La tele solo reproduce lo que se le pide y avisa de por
  // dónde va, con los mismos avisos que ExoPlayer.
  var CHANNEL = 'com.sonaris.kv.tele';
  var WAIT_MS = 8000;
  var socket = null;
  var tv = null;
  var tvs = [];
  var active = false;
  var status = '';
  var waitTimer = null;
  var retryTimer = null;
  var retried = false;
  var lyricsSent = '';
  var address = '';

  function player() { return root.SonarisKVPlayer; }

  function say(text) {
    status = text;
    paint();
  }

  function emit(event, data) {
    if (!socket || socket.readyState !== 1) return;
    socket.send(JSON.stringify({ method: 'ms.channel.emit', params: { event: event, data: data || {}, to: 'host' } }));
  }

  // La misma forma que el puente nativo: android.js no distingue una salida de otra.
  var output = {
    load: function (json) {
      lyricsSent = '';
      emit('cargar', JSON.parse(json));
    },
    setNext: function (json) { emit('siguiente', { item: json ? JSON.parse(json) : null }); },
    play: function () { emit('play'); },
    pause: function () { emit('pause'); },
    seek: function (positionMs, ack) { emit('seek', { positionMs: positionMs, ack: ack }); },
    unload: function () { emit('descargar'); }
  };

  // Notificación y pantalla de bloqueo del móvil.
  function mirror() {
    var info = root.SonarisMediaSession && root.SonarisMediaSession.info();
    if (!active || !info) return;
    var state = player().getPlaybackState();
    root.SonarisAndroid.bridge.remote(JSON.stringify({
      active: true, title: info.title, artist: info.artist, album: info.album, artwork: info.artwork,
      playing: state.isPlaying,
      positionMs: Math.round(state.positionSeconds * 1000),
      durationMs: Math.round(state.durationSeconds * 1000)
    }));
  }

  function sendLyrics() {
    var lyrics = player().getLyricsState();
    if (!lyrics.track) return;
    var key = lyrics.track.id + '|' + lyrics.status + '|' + lyrics.lines.length;
    if (key === lyricsSent) return;
    lyricsSent = key;
    emit('letra', {
      lines: lyrics.lines.map(function (line) { return { time: line.time, text: line.text }; }),
      plain: lyrics.lines.length ? '' : String(lyrics.plainLyrics || '').slice(0, 6000)
    });
  }

  function badge() {
    var element = root.document && root.document.getElementById('tv-badge');
    if (!element) return;
    element.hidden = !active;
    element.textContent = active ? 'En ' + (tv.name || 'la tele') : '';
    root.document.documentElement.classList.toggle('on-tv', active);
  }

  function activate() {
    if (active) return;
    active = true;
    lyricsSent = '';
    player().changeOutput(function () {
      root.SonarisQuality.setOutput('tele');
      root.SonarisAndroid.setOutput(output);
    });
    badge();
    say('Conectado: lo que pongas sonará en la tele.');
  }

  // Al volver al móvil la música queda en pausa, en el mismo punto.
  function deactivate() {
    if (!active) return;
    active = false;
    player().changeOutput(function () {
      root.SonarisQuality.setOutput('');
      root.SonarisAndroid.setOutput(null);
    }, true);
    root.SonarisAndroid.bridge.remote(JSON.stringify({ active: false }));
    badge();
  }

  function close() {
    clearTimeout(waitTimer);
    clearTimeout(retryTimer);
    if (!socket) return;
    socket.onmessage = socket.onclose = null;
    socket.close();
    socket = null;
  }

  function finish(text) {
    deactivate();
    close();
    tv = null;
    say(text);
  }

  function disconnect() {
    if (!tv) return;
    // Primero se vacía la tele (al cambiar de salida) y después se despide.
    deactivate();
    emit('adios');
    close();
    tv = null;
    say('Desconectado de la tele.');
  }

  function isHost(client) { return Boolean(client && client.isHost); }

  function receive(message) {
    var packet;
    try { packet = JSON.parse(message.data); } catch (error) { return; }
    var data = packet.data || {};
    if (packet.event === 'ms.channel.connect') {
      if ((data.clients || []).some(isHost)) emit('hola');
      else say('En la tele, abre Sonaris-KV y pulsa «Conectar móvil».');
    } else if (packet.event === 'ms.channel.clientConnect') {
      if (isHost(data)) emit('hola');
    } else if (packet.event === 'ms.channel.clientDisconnect') {
      if (isHost(data)) finish('La tele ha salido de «Conectar móvil».');
    } else if (packet.event === 'listo') {
      clearTimeout(waitTimer);
      retried = false;
      activate();
    } else if (packet.event === 'audio' && active) {
      root.SonarisAndroid.tvEvent(data);
      sendLyrics();
      mirror();
    } else if (packet.event === 'orden' && active) {
      root.SonarisMediaSession.command(data.name, data.value);
    } else if (packet.event === 'relevo') {
      finish('Otro móvil ha tomado el control de la tele.');
    } else if (packet.event === 'adios') {
      finish('La tele ha cerrado la conexión.');
    }
  }

  function open() {
    socket = new root.WebSocket('ws://' + tv.ip + ':8001/api/v2/channels/' + CHANNEL + '?name=Movil');
    socket.onmessage = receive;
    socket.onclose = function () {
      socket = null;
      // Un corte suelto se reintenta una vez; la tele vuelve a recibir la canción.
      if (active && !retried) {
        retried = true;
        deactivate();
        retryTimer = setTimeout(open, 1500);
        return;
      }
      finish('Se ha perdido la conexión con la tele.');
    };
  }

  function connect(target) {
    disconnect();
    tv = target;
    retried = false;
    say('Conectando con ' + (tv.name || tv.ip) + '…');
    open();
    waitTimer = setTimeout(function () {
      if (!active) finish('La tele no responde. ¿Está abierta «Conectar móvil»?');
    }, WAIT_MS);
  }

  function search() {
    say(address ? 'Preguntando a ' + address + '…' : 'Buscando teles en la Wi-Fi…');
    return root.SonarisAndroid.findTvs(address).then(function (result) {
      tvs = result.list;
      if (active) return say('Conectado: lo que pongas sonará en la tele.');
      say(tvs.length ? 'Elige tu tele:' : 'No se ha encontrado ninguna tele. Prueba escribiendo su IP.');
    });
  }

  function paint() {
    var document = root.document;
    if (!document || !document.getElementById('tv-status')) return;
    document.getElementById('tv-status').textContent = status;
    document.getElementById('tv-disconnect').hidden = !tv;
    var list = document.getElementById('tv-list');
    list.textContent = '';
    tvs.forEach(function (item) {
      var button = document.createElement('button');
      button.type = 'button';
      var current = active && tv && tv.ip === item.ip;
      button.className = 'sheet-item' + (current ? ' is-active' : '');
      button.textContent = (current ? '✔ ' : '') + (item.name || item.model || item.ip);
      button.addEventListener('click', function () { if (!current) connect(item); });
      list.appendChild(button);
    });
  }

  // Al abrir la hoja se busca solo, salvo que ya esté conectado.
  function opened() {
    paint();
    if (!active) search();
  }

  if (root.document && root.document.getElementById('tv-search')) {
    root.document.getElementById('tv-search').addEventListener('click', search);
    root.document.getElementById('tv-disconnect').addEventListener('click', disconnect);
    root.document.getElementById('tv-address').addEventListener('input', function (event) {
      address = event.target.value.trim();
    });
  }

  var api = {
    opened: opened, search: search, connect: connect, disconnect: disconnect,
    status: function () { return status; }, isActive: function () { return active; }
  };
  root.SonarisTvLink = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
