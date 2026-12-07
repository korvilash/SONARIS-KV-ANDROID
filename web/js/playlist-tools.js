(function (root) {
  'use strict';

  // Dentro de una playlist propia: añadir canciones buscando y ordenar arrastrando.
  var EDGE = 70;
  var SPEED = 10;
  // Canciones añadidas desde que se abrió la app: se señalan al ordenar.
  var recent = {};
  // Una sola cola para todos los añadidos: dos a la vez podrían pisarse en el servidor.
  var chain = Promise.resolve();

  function ids(tracks) {
    return tracks.map(function (track) { return String(track.id); });
  }

  function remember(playlistId, songId) {
    (recent[playlistId] || (recent[playlistId] = {}))[songId] = true;
  }

  function isRecent(playlistId, songId) {
    return Boolean(recent[playlistId] && recent[playlistId][songId]);
  }

  // Guardar el orden reescribe la lista entera: si cambió en otro sitio mientras
  // se ordenaba, no se pisa.
  function saveOrder(api, playlistId, before, after) {
    return api.getPlaylist(playlistId).then(function (playlist) {
      if (ids(playlist.entry).join() !== before.join()) {
        throw new Error('La playlist ha cambiado en otro sitio. Cancela, sal de ella y vuelve a entrar.');
      }
      return api.replacePlaylistTracks(playlistId, after);
    });
  }

  function createAdder(api, playlistId) {
    var added = 0;
    return {
      add: function (songId) {
        var result = chain.then(function () {
          return api.updatePlaylist(playlistId, { songIdsToAdd: [songId] });
        }).then(function () {
          added += 1;
          remember(playlistId, songId);
        });
        chain = result.catch(function () {});
        return result;
      },
      finish: function () { return chain.then(function () { return added; }); }
    };
  }

  // Para una ventana con campos de texto. Devuelve la función que lo deshace.
  function hold(element) {
    // La página de detrás se queda fija: al salir el teclado, se desplazaría
    // hasta el final. Fija marca scroll 0, así que la memoria de posición espera.
    var thaw = root.SonarisScrollMemory ? root.SonarisScrollMemory.freeze() : null;
    var top = root.scrollY;
    var style = root.document.body.style;
    style.position = 'fixed';
    style.top = -top + 'px';
    style.width = '100%';

    // La ventana ocupa solo lo que el teclado deja libre.
    var viewport = root.visualViewport;
    function fit() {
      element.style.top = viewport.offsetTop + 'px';
      element.style.height = viewport.height + 'px';
      element.style.bottom = 'auto';
    }
    if (viewport) {
      viewport.addEventListener('resize', fit);
      viewport.addEventListener('scroll', fit);
      fit();
    }
    element.classList.add('is-held');

    return function () {
      if (viewport) {
        viewport.removeEventListener('resize', fit);
        viewport.removeEventListener('scroll', fit);
      }
      element.classList.remove('is-held');
      element.style.top = element.style.height = element.style.bottom = '';
      style.position = style.top = style.width = '';
      root.scrollTo(0, top);
      if (thaw) thaw();
    };
  }

  function node(tag, className, text) {
    var element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function button(className, text, run) {
    var element = node('button', className, text);
    element.type = 'button';
    element.addEventListener('click', run);
    return element;
  }

  function panel(label) {
    var element = node('section', 'overlay-panel tool-panel');
    element.setAttribute('aria-label', label);
    var card = node('div', 'overlay-card tool-card');
    var heading = node('div', 'overlay-heading');
    heading.appendChild(node('h2', '', label));
    card.appendChild(heading);
    element.appendChild(card);
    document.body.appendChild(element);
    var release = hold(element);
    return {
      card: card,
      heading: heading,
      close: function () {
        release();
        element.remove();
      }
    };
  }

  function trackLine(track, setCover) {
    var row = node('div', 'tool-row');
    var cover = node('img', 'track-cover');
    cover.alt = '';
    cover.loading = 'lazy';
    cover.draggable = false;
    setCover(cover, track.coverArt || track.albumId, 100);
    var information = node('div', 'tool-information');
    information.appendChild(node('strong', '', track.title || 'Canción sin título'));
    information.appendChild(node('small', '', track.artist || ''));
    row.appendChild(cover);
    row.appendChild(information);
    return row;
  }

  function label(row, text) {
    var information = row.querySelector('.tool-information');
    var tag = information.querySelector('.tool-tag') || information.appendChild(node('span', 'tool-tag'));
    tag.textContent = text;
  }

  function middle(row) {
    var box = row.getBoundingClientRect();
    return box.top + box.height / 2;
  }

  // options: { api, playlist, tracks, setCover(image, id, size), onChanged() }
  function reorder(options) {
    var view = panel('Ordenar');
    var list = node('div', 'tool-list');
    var message = node('p', 'tool-message', 'Arrastra ≡ para mover cada canción.');
    message.setAttribute('role', 'status');
    var drag = null;
    var pointer = null;
    var pointerY = 0;
    var frame = null;

    // Se mueven las vecinas: la que está bajo el dedo nunca sale del documento.
    function place() {
      while (drag.previousElementSibling && pointerY < middle(drag.previousElementSibling)) {
        list.insertBefore(drag.previousElementSibling, drag.nextSibling);
      }
      while (drag.nextElementSibling && pointerY > middle(drag.nextElementSibling)) {
        list.insertBefore(drag.nextElementSibling, drag);
      }
    }

    // Cerca de los bordes la lista avanza sola.
    function tick() {
      if (!drag) return;
      var box = list.getBoundingClientRect();
      if (pointerY < box.top + EDGE) list.scrollTop -= SPEED;
      else if (pointerY > box.bottom - EDGE) list.scrollTop += SPEED;
      place();
      frame = root.requestAnimationFrame(tick);
    }

    function move(event) {
      if (event.pointerId === pointer) pointerY = event.clientY;
    }

    function drop() {
      if (!drag) return;
      place();
      drag.classList.remove('is-dragging');
      drag = null;
      root.cancelAnimationFrame(frame);
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', release);
      document.removeEventListener('pointercancel', release);
    }

    function release(event) {
      if (event.pointerId === pointer) drop();
    }

    function close() {
      drop();
      view.close();
    }

    options.tracks.forEach(function (track, index) {
      var row = trackLine(track, options.setCover);
      row.setAttribute('data-index', String(index));
      if (isRecent(options.playlist.id, track.id)) {
        row.classList.add('is-added');
        label(row, 'Nueva');
      }
      var handle = node('button', 'tool-handle', '≡');
      handle.type = 'button';
      handle.setAttribute('aria-label', 'Mover ' + (track.title || 'canción'));
      handle.addEventListener('pointerdown', function (event) {
        if (drag) return;
        event.preventDefault();
        drag = row;
        pointer = event.pointerId;
        pointerY = event.clientY;
        row.classList.add('is-dragging');
        document.addEventListener('pointermove', move);
        document.addEventListener('pointerup', release);
        document.addEventListener('pointercancel', release);
        frame = root.requestAnimationFrame(tick);
      });
      row.appendChild(handle);
      list.appendChild(row);
    });

    var cancel = button('', 'Cancelar', close);
    var save = button('tool-confirm', 'Guardar', function () {
      drop();
      var before = ids(options.tracks);
      var after = Array.prototype.map.call(list.children, function (row) {
        return before[Number(row.getAttribute('data-index'))];
      });
      if (after.join() === before.join()) {
        close();
        return;
      }
      // Mientras se guarda no se puede cerrar: el resultado se perdería de vista.
      save.disabled = cancel.disabled = true;
      message.textContent = 'Guardando…';
      saveOrder(options.api, options.playlist.id, before, after).then(function () {
        close();
        options.onChanged();
      }).catch(function (error) {
        save.disabled = cancel.disabled = false;
        message.textContent = 'No se pudo guardar: ' + error.message;
      });
    });
    view.heading.appendChild(cancel);
    view.heading.appendChild(save);
    view.card.appendChild(message);
    view.card.appendChild(list);
  }

  function addSongs(options) {
    var view = panel('Añadir canciones');
    var input = node('input', 'tool-search');
    var message = node('p', 'tool-message', 'Busca y toca + para añadirla.');
    var list = node('div', 'tool-list');
    var adder = createAdder(options.api, options.playlist.id);
    var present = {};
    var timer = null;
    var sequence = 0;
    var count = 0;

    ids(options.tracks).forEach(function (id) { present[id] = true; });
    // Sin foco automático: el teclado sale al tocar el campo.
    input.type = 'search';
    input.placeholder = 'Canción, artista o álbum';
    input.setAttribute('aria-label', 'Buscar canciones para añadir');
    input.setAttribute('autocorrect', 'off');
    input.setAttribute('enterkeyhint', 'search');
    message.setAttribute('role', 'status');

    function result(song) {
      var row = trackLine(song, options.setCover);
      var title = song.title || 'canción';
      var add = button('tool-add', '+', function () {
        present[song.id] = true;
        add.disabled = true;
        add.textContent = '…';
        adder.add(song.id).then(function () {
          markAdded();
          count += 1;
          message.textContent = count === 1 ? '1 canción añadida' : count + ' canciones añadidas';
        }).catch(function (error) {
          delete present[song.id];
          add.disabled = false;
          add.textContent = '+';
          message.textContent = 'No se pudo añadir: ' + error.message;
        });
      });
      function markAdded() {
        row.classList.add('is-added');
        add.disabled = true;
        add.textContent = '✓';
        label(row, 'Añadida');
      }
      add.setAttribute('aria-label', 'Añadir ' + title);
      row.appendChild(add);
      if (present[song.id] && isRecent(options.playlist.id, song.id)) markAdded();
      else if (present[song.id]) {
        row.classList.add('is-present');
        add.disabled = true;
        add.textContent = '✓';
        add.setAttribute('aria-label', 'Ya está en la lista: ' + title);
        label(row, 'Ya está en la lista');
      }
      list.appendChild(row);
    }

    function search() {
      var query = input.value.trim();
      var turn = ++sequence;
      if (!query) {
        list.textContent = '';
        message.textContent = 'Busca y toca + para añadirla.';
        return;
      }
      message.textContent = 'Buscando…';
      options.api.search(query).then(function (found) {
        if (turn !== sequence) return;
        list.textContent = '';
        found.song.forEach(result);
        message.textContent = found.song.length ? '' : 'No se encontraron canciones.';
      }).catch(function (error) {
        if (turn === sequence) message.textContent = 'No se pudo buscar: ' + error.message;
      });
    }

    input.addEventListener('input', function () {
      root.clearTimeout(timer);
      timer = root.setTimeout(search, 300);
    });
    input.addEventListener('keydown', function (event) {
      if (event.key !== 'Enter') return;
      root.clearTimeout(timer);
      input.blur();
      search();
    });

    view.heading.appendChild(button('tool-confirm', 'Hecho', function () {
      root.clearTimeout(timer);
      sequence += 1;
      view.close();
      adder.finish().then(function (total) { if (total) options.onChanged(); });
    }));
    view.card.appendChild(input);
    view.card.appendChild(message);
    view.card.appendChild(list);
  }

  var api = {
    hold: hold,
    reorder: reorder,
    addSongs: addSongs,
    saveOrder: saveOrder,
    createAdder: createAdder,
    remember: remember,
    isRecent: isRecent
  };
  root.SonarisPlaylistTools = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
