(function (root) {
  'use strict';

  // PRUEBA: comprobar que el móvil encuentra la tele y que ambos se hablan por el
  // canal Smart View (WebSocket en el puerto 8001 de la tele). Aún no envía música.
  var CHANNEL = 'com.sonaris.kv.mando';
  var WAIT_MS = 8000;
  var log = [];
  var tvs = [];
  var address = '';
  var socket = null;
  var timer = null;
  var view = null;

  function note(text) {
    log.push(text);
    log = log.slice(-12);
    paint();
  }

  function close() {
    clearTimeout(timer);
    if (!socket) return;
    socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
    socket.close();
    socket = null;
  }

  function search() {
    log = [];
    tvs = [];
    note(address ? 'Preguntando a ' + address + '…' : 'Buscando teles en la Wi-Fi…');
    return root.SonarisAndroid.findTvs(address).then(function (result) {
      tvs = result.list;
      if (result.own) note('IP de este móvil: ' + result.own);
      note(tvs.length ? 'Teles encontradas: ' + tvs.length :
        'No se ha encontrado ninguna tele. Prueba escribiendo su IP.');
    });
  }

  function connect(tv) {
    close();
    var greeted = false;
    note('Conectando con ' + tv.ip + '…');
    socket = new root.WebSocket('ws://' + tv.ip + ':8001/api/v2/channels/' + CHANNEL + '?name=Movil');

    function greet() {
      if (greeted) return;
      greeted = true;
      var track = root.SonarisKVPlayer && root.SonarisKVPlayer.getLyricsState().track;
      var text = track ? 'En el móvil: ' + track.title : 'Hola desde el móvil';
      socket.send(JSON.stringify({ method: 'ms.channel.emit',
        params: { event: 'saludo', data: { text: text }, to: 'host' } }));
      note('Saludo enviado, esperando respuesta…');
    }

    function isHost(client) { return Boolean(client && client.isHost); }

    socket.onmessage = function (message) {
      var data;
      try { data = JSON.parse(message.data); } catch (error) { return; }
      if (data.event === 'ms.channel.connect') {
        note('Canal abierto.');
        if ((data.data.clients || []).some(isHost)) greet();
        else note('La app de prueba no está abierta en la tele. Ábrela.');
      } else if (data.event === 'ms.channel.clientConnect') {
        if (isHost(data.data)) greet();
      } else if (data.event === 'recibido') {
        clearTimeout(timer);
        note('✔ FUNCIONA: la tele ha respondido.');
      } else {
        note('Aviso de la tele: ' + data.event);
      }
    };
    socket.onerror = function () { note('✖ No se pudo conectar con la tele.'); };
    socket.onclose = function (event) { note('Conexión cerrada (' + event.code + ').'); };
    timer = setTimeout(function () { note('✖ Sin respuesta de la tele.'); }, WAIT_MS);
  }

  function element(tag, className, text) {
    var result = root.document.createElement(tag);
    if (className) result.className = className;
    if (text) result.textContent = text;
    return result;
  }

  function button(text, action) {
    var result = element('button', 'settings-button', text);
    result.type = 'button';
    result.addEventListener('click', action);
    return result;
  }

  function paint() {
    if (!view) return;
    view.textContent = '';
    var input = element('input', 'settings-input');
    input.placeholder = 'IP de la tele (opcional)';
    input.inputMode = 'decimal';
    input.value = address;
    input.setAttribute('aria-label', 'IP de la tele');
    input.addEventListener('input', function () { address = input.value.trim(); });
    view.appendChild(input);
    view.appendChild(button('Buscar tele', search));
    tvs.forEach(function (tv) {
      view.appendChild(button('Conectar con ' + (tv.name || tv.model || tv.ip), function () { connect(tv); }));
    });
    log.forEach(function (line) { view.appendChild(element('p', 'settings-note', line)); });
  }

  function render(card) {
    card.appendChild(element('p', 'settings-note',
      'Abre «Sonaris Prueba» en la tele y comprueba si se conectan. Todavía no envía música.'));
    view = element('div');
    view.style.display = 'grid';
    view.style.gap = '.5rem';
    card.appendChild(view);
    paint();
  }

  var api = { render: render, search: search, connect: connect, close: close,
    lines: function () { return log.slice(); } };
  root.SonarisTvLink = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
