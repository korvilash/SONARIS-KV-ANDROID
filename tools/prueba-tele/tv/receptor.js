// La tele abre el canal Smart View como anfitriona, contra su propio puerto 8001.
(function (root) {
  'use strict';
  var URL = 'ws://127.0.0.1:8001/api/v2/channels/com.sonaris.kv.mando?name=Tele';
  var lines = [];

  function byId(id) { return root.document.getElementById(id); }
  function status(text) { byId('estado').textContent = text; }

  function note(text) {
    lines.push(text);
    lines = lines.slice(-9);
    byId('registro').textContent = '';
    lines.forEach(function (line) {
      var row = root.document.createElement('p');
      row.textContent = line;
      byId('registro').appendChild(row);
    });
  }

  function checkService() {
    var request = new root.XMLHttpRequest();
    request.onload = function () { note('Servicio Smart View: responde (' + request.status + ')'); };
    request.onerror = function () { note('Servicio Smart View: no responde por HTTP'); };
    request.open('GET', 'http://127.0.0.1:8001/api/v2/');
    request.send();
  }

  function open() {
    var socket = new root.WebSocket(URL);
    socket.onmessage = function (message) {
      var data;
      try { data = JSON.parse(message.data); } catch (error) { return; }
      note('Aviso: ' + data.event);
      if (data.event === 'ms.channel.connect') status('Esperando al móvil…');
      else if (data.event === 'ms.channel.clientConnect') status('Móvil conectado');
      else if (data.event === 'ms.channel.clientDisconnect') status('Esperando al móvil…');
      else if (data.event === 'saludo') {
        status('✔ FUNCIONA — ' + String(data.data && data.data.text));
        socket.send(JSON.stringify({ method: 'ms.channel.emit',
          params: { event: 'recibido', data: {}, to: data.from } }));
      }
    };
    socket.onerror = function () { note('Error en el canal'); };
    socket.onclose = function (event) {
      status('✖ Canal cerrado (' + event.code + '). Reintentando…');
      root.setTimeout(open, 4000);
    };
  }

  root.document.addEventListener('keydown', function (event) {
    if (event.keyCode === 10009 && root.tizen) root.tizen.application.getCurrentApplication().exit();
  });
  try {
    byId('ip').textContent += '  IP de la tele: ' + root.webapis.network.getIp();
  } catch (error) { note('No se puede leer la IP de la tele'); }
  checkService();
  open();
})(this);
