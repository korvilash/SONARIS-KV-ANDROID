(function (root) {
  'use strict';

  // Botones de descargar, marcas en las canciones y la pestaña Descargas.

  function size(bytes) {
    if (bytes >= 1073741824) return (bytes / 1073741824).toFixed(1).replace('.', ',') + ' GB';
    if (bytes >= 1048576) return Math.round(bytes / 1048576) + ' MB';
    return bytes ? '1 MB' : '0 MB';
  }

  function songs(count) { return count + (count === 1 ? ' canción' : ' canciones'); }

  // options: { downloads, setCover(image, id, size), setIcon(element, name, label), actions(title, list), toast(text) }
  function create(options) {
    var downloads = options.downloads;

    function node(tag, className, text) {
      var element = document.createElement(tag);
      if (className) element.className = className;
      if (text !== undefined) element.textContent = text;
      return element;
    }

    function button(label, className, run) {
      var element = node('button', className, label);
      element.type = 'button';
      element.addEventListener('click', function () { run(element); });
      return element;
    }

    function confirmRemove(title, label, run) {
      options.actions(title, [{ label: label, run: function () {
        run();
        options.toast('Descarga borrada');
      } }]);
    }

    function download(group, tracks) {
      if (!tracks.length) return;
      if (!downloads.add(group, tracks)) {
        options.toast('No se pudo guardar la lista de descargas');
        return;
      }
      if (!downloads.totals().pending) options.toast('Ya estaba descargado');
      else options.toast(group.type === 'song' ? 'Descargando la canción' : 'Descarga empezada');
    }

    // ---- Botón de un álbum o una playlist
    function paintGroupButton(element) {
      var type = element.getAttribute('data-download-type');
      var status = downloads.groupStatus(type, element.getAttribute('data-download-id'));
      var label = 'Descargar';
      if (status.state === 'downloading') label = 'Descargando ' + status.done + '/' + status.total;
      else if (status.state === 'done') label = 'Descargado';
      else if (status.state === 'partial') label = 'Reintentar (' + status.failed + ')';
      if (element.getAttribute('data-label') === label) return;
      element.setAttribute('data-label', label);
      options.setIcon(element, status.state === 'done' ? 'downloaded' : 'download', label);
      element.classList.toggle('is-active', status.state === 'done');
    }

    function groupButton(group, tracks) {
      var element = button('', 'detail-action detail-secondary download-group', function () {
        var status = downloads.groupStatus(group.type, group.id);
        var name = group.name || 'Descarga';
        if (status.state === 'none') download(group, tracks);
        else if (status.state === 'partial') downloads.retry();
        else {
          confirmRemove(name, status.state === 'done' ? 'Quitar descarga' : 'Cancelar y borrar la descarga',
            function () { downloads.remove(group.type, group.id); });
        }
      });
      element.setAttribute('data-download-type', group.type);
      element.setAttribute('data-download-id', group.id);
      element.disabled = !tracks.length;
      paintGroupButton(element);
      return element;
    }

    // ---- Canciones
    function toggleSong(track) {
      var state = downloads.state(track.id);
      if (state === 'done' || state === 'queued') {
        downloads.removeSong(track.id);
        options.toast(state === 'done' ? 'Descarga borrada' : 'Descarga cancelada');
      } else if (state === 'failed') downloads.retry();
      else download({ type: 'song' }, [track]);
    }

    function songLabel(id) {
      var state = downloads.state(id);
      return state === 'done' ? 'Quitar descarga' : state === 'queued' ? 'Cancelar descarga' :
        state === 'failed' ? 'Reintentar descarga' : 'Descargar';
    }

    function paintRow(row) {
      var id = row.getAttribute('data-track-id');
      var state = downloads.state(id);
      row.classList.toggle('is-downloaded', state === 'done');
      row.classList.toggle('is-downloading', state === 'queued');
      var control = row.querySelector('.track-download');
      if (control) control.setAttribute('aria-label', songLabel(id) + ': ' + control.getAttribute('data-title'));
    }

    // Va oculto en la fila: lo pulsa el menú «⋯».
    function decorateRow(row, track) {
      if (!downloads.isOpen() || !track.id) return;
      var control = button('', 'track-queue track-download', function () { toggleSong(track); });
      control.setAttribute('data-title', track.title || 'canción');
      row.appendChild(control);
      paintRow(row);
    }

    // La opción del menú del reproductor.
    function menuItem(track) {
      if (!downloads.isOpen() || !track.id) return null;
      return { label: songLabel(track.id), run: function () { toggleSong(track); } };
    }

    function paint() {
      Array.prototype.forEach.call(document.querySelectorAll('.track-row[data-track-id]'), paintRow);
      Array.prototype.forEach.call(document.querySelectorAll('.download-group'), paintGroupButton);
    }

    // ---- Pestaña Descargas
    function describe(group) {
      var kind = group.type === 'album' ? 'Álbum' : group.type === 'playlist' ? 'Playlist' : 'Canciones';
      var total = group.tracks.length;
      return kind + (group.subtitle ? ' · ' + group.subtitle : '') + ' · ' +
        (group.done < total ? group.done + ' de ' + songs(total) : songs(total)) +
        (group.size ? ' · ' + size(group.size) : '');
    }

    function summaryText(totals) {
      var text = songs(totals.songs) + ' en este móvil · ' + size(totals.size);
      if (totals.waiting) {
        return text + ' · ' + (totals.waiting === 'wifi' ? 'Esperando Wi-Fi' : 'Esperando conexión') +
          ' (' + totals.pending + ' pendientes)';
      }
      if (totals.pending) {
        return text + ' · Descargando, quedan ' + totals.pending + (totals.current ? ': ' + totals.current : '');
      }
      if (totals.failed) return text + ' · ' + totals.failed + ' sin descargar';
      return text;
    }

    // view: { offline, reconnect(), open(key) }
    function render(items, view) {
      var scroll = root.pageYOffset;
      items.textContent = '';
      var totals = downloads.totals();
      var list = downloads.groups();
      var panel = node('div', 'downloads');
      panel.setAttribute('data-downloads', '');
      if (view.offline) {
        var banner = node('div', 'downloads-offline');
        banner.appendChild(node('p', '', 'Sin conexión con Navidrome. Puedes escuchar lo descargado.'));
        banner.appendChild(button('Reconectar', 'downloads-action', view.reconnect));
        panel.appendChild(banner);
      }
      if (!list.length) {
        panel.appendChild(node('p', 'downloads-empty', 'Aún no has descargado nada. Usa «Descargar» en un álbum ' +
          'o una playlist, o el menú «⋯» de una canción.'));
        items.appendChild(panel);
        return;
      }
      panel.appendChild(node('p', 'downloads-summary', summaryText(totals)));
      var actions = node('div', 'downloads-actions');
      if (totals.pending) actions.appendChild(button('Cancelar pendientes', 'downloads-action', downloads.cancelPending));
      if (totals.failed) actions.appendChild(button('Reintentar', 'downloads-action', downloads.retry));
      actions.appendChild(button('Borrar todo', 'downloads-action is-danger', function () {
        confirmRemove('Borrar todas las descargas', 'Borrar ' + size(totals.size), downloads.removeAll);
      }));
      panel.appendChild(actions);
      list.forEach(function (group) {
        var row = node('div', 'download-row');
        var open = button('', 'download-open', function () { view.open(group.key); });
        var cover = node('img', 'download-cover');
        options.setCover(cover, group.coverArt || (group.tracks[0] &&
          (group.tracks[0].coverArt || group.tracks[0].albumId)), 160);
        var copy = node('span', 'download-copy');
        copy.appendChild(node('strong', '', group.name || 'Sin nombre'));
        copy.appendChild(node('small', '', describe(group)));
        open.appendChild(cover);
        open.appendChild(copy);
        row.appendChild(open);
        var remove = button('', 'download-remove', function () {
          confirmRemove(group.name || 'Descarga', 'Quitar descarga', function () {
            downloads.removeGroup(group.key);
          });
        });
        options.setIcon(remove, 'trash');
        remove.setAttribute('aria-label', 'Quitar descarga: ' + (group.name || ''));
        row.appendChild(remove);
        panel.appendChild(row);
      });
      items.appendChild(panel);
      root.scrollTo(0, scroll);
    }

    function group(key) {
      return downloads.groups().filter(function (candidate) { return candidate.key === key; })[0] || null;
    }

    return {
      groupButton: groupButton,
      decorateRow: decorateRow,
      menuItem: menuItem,
      paint: paint,
      render: render,
      group: group,
      describe: describe,
      size: size
    };
  }

  var api = { create: create, size: size };
  root.SonarisDownloadsView = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
