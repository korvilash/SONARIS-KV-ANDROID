(function (root) {
  'use strict';

  // Cada pestaña conserva lo que tenía abierto (lista, álbum, artista…) y su
  // camino de «Atrás». Listas, Álbumes, Artistas y Descargas son la misma pestaña: Biblioteca.
  var LIBRARY = ['playlists', 'albums', 'artists', 'downloads'];

  function group(section) {
    return LIBRARY.indexOf(section) >= 0 ? 'library' : section;
  }

  function create() {
    var saved = {};
    return {
      keep: function (section, route, history) {
        saved[group(section)] = { section: section, route: route, history: history.slice() };
      },
      // null si esa pestaña no se ha visitado.
      get: function (section) {
        var entry = saved[group(section)];
        return entry ? { section: entry.section, route: entry.route, history: entry.history.slice() } : null;
      },
      // Una playlist borrada no debe reaparecer en ninguna pestaña.
      forgetPlaylist: function (id) {
        Object.keys(saved).forEach(function (key) {
          var gone = saved[key].history.concat(saved[key].route).some(function (route) {
            return route.type === 'playlist' && String(route.id) === String(id);
          });
          if (gone) delete saved[key];
        });
      },
      clear: function () { saved = {}; }
    };
  }

  var api = { create: create, group: group };
  root.SonarisTabMemory = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
