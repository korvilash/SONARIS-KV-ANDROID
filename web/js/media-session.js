(function (root) {
  'use strict';

  // Notificación, pantalla de bloqueo, auriculares, coche y reloj. La sesión de
  // medios la mantiene la parte nativa: aquí solo se le describe la canción y se
  // atienden sus botones.
  var handlers = null;
  var current = null;

  function describe(track, artwork) {
    var largest = (artwork || [])[(artwork || []).length - 1];
    return {
      title: track.title || 'Canción sin título',
      artist: track.artist || 'Artista desconocido',
      album: track.album || '',
      artwork: largest ? largest.src : ''
    };
  }

  var remoteCommand = null;

  // Reutilizar la sesión nativa de salida remota sin cambiar el audio de ExoPlayer.
  function mirror(device, destination, artwork, send) {
    var android = root.SonarisAndroid;
    if (!android || !android.bridge || !android.bridge.remote) return;
    if (android.tvActive && android.tvActive()) {
      remoteCommand = null;
      return;
    }
    if (!device) {
      if (remoteCommand) android.bridge.remote(JSON.stringify({ active: false }));
      remoteCommand = null;
      return;
    }
    remoteCommand = send;
    android.bridge.remote(JSON.stringify({
      active: true, title: device.title, artist: device.artist, album: 'Sonaris Connect · ' + destination,
      artwork: artwork, playing: device.playing, positionMs: Math.round(device.position * 1000),
      durationMs: Math.round(device.duration * 1000)
    }));
  }

  function command(name, value) {
    if (remoteCommand && !root.SonarisAndroid.tvActive()) return remoteCommand(name, value);
    if (!handlers || !handlers[name]) return;
    handlers[name](value);
  }

  root.SonarisMediaSession = {
    mirror: mirror,
    describe: describe,
    command: command,
    info: function () { return current; },
    setHandlers: function (value) { handlers = value; },
    setTrack: function (track, artwork) { current = track ? describe(track, artwork) : null; },
    // El reproductor las llama; en Android la sesión sigue sola el estado de ExoPlayer.
    prepare: function () {},
    apply: function () {},
    setPlaying: function () {},
    setPosition: function () {}
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
