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

  function command(name, value) {
    if (!handlers || !handlers[name]) return;
    handlers[name](value);
  }

  root.SonarisMediaSession = {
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
