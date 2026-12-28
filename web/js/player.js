(function (root) {
  'use strict';

  // En Android la música la reproduce ExoPlayer a través de un objeto con la forma de <audio>.
  var audio = (root.SonarisAndroid && root.SonarisAndroid.audio) || document.createElement('audio');
  audio.preload = 'none';
  var bar = document.getElementById('player-bar');
  var title = document.getElementById('player-title');
  var artist = document.getElementById('player-artist');
  var album = document.getElementById('player-album');
  var fullArtist = document.getElementById('full-player-artist');
  var fullAlbum = document.getElementById('full-player-album');
  var message = document.getElementById('playback-message');
  var playButton = document.getElementById('play-toggle');
  var previousButton = document.getElementById('previous-track');
  var nextButton = document.getElementById('next-track');
  var shuffleButton = document.getElementById('shuffle-toggle');
  var repeatButton = document.getElementById('repeat-toggle');
  var cover = document.getElementById('player-cover');
  var seekBar = document.getElementById('seek-bar');
  var timeLabel = document.getElementById('playback-time');
  var elapsedLabel = document.getElementById('elapsed-time');
  var fullCover = document.getElementById('full-player-cover');
  var fullPlayButton = document.getElementById('full-toggle');
  var fullSeekBar = document.getElementById('full-seek');
  var repeatOneMark = document.getElementById('repeat-one-mark');
  var lyricsContent = document.getElementById('lyrics-content');
  var qualityLabel = document.getElementById('quality-label');
  var Quality = root.SonarisQuality;
  var Media = root.SonarisMediaSession || null;
  var lyricsService = root.SonarisKVLyrics ? root.SonarisKVLyrics.create({
    online: function () { return root.SonarisQuality ? root.SonarisQuality.lyricsOnline() : true; }
  }) : null;
  // La letra actual se quedó sin buscar en internet por no haber Wi-Fi.
  var lyricsSkipped = false;
  var playbackMessageTimer = null;
  var PLAYBACK_MESSAGE_DURATION_MS = 4500;
  var currentTrack = null;
  var queue = [];
  var queueIndex = -1;
  var originalQueue = [];
  var currentQueueEntry = null;
  var pendingQueue = [];
  var previousQueueEntries = [];
  var playedQueueEntries = [];
  var removedQueueEntries = [];
  var queueEntryId = 0;
  var shuffle = false;
  var repeat = 'off';
  var activeSeekBar = null;
  var playbackLocked = false;
  var synchronizedPlayback = null;
  var positionSeconds = 0;
  var queueListener = null;
  var playbackListener = null;
  var playStateListener = null;
  var lyricsListener = null;
  var contextHandler = null;
  var recentTracks = [];
  var currentApi = null;
  var loaded = false;
  var sourceList = [];
  var sourceIndex = 0;
  var streamOffset = 0;
  var pendingSeek = 0;
  var reloading = false;
  var clockStarted = false;
  var loadToken = 0;
  var wantsPlaying = false;
  var sleepHold = false;
  var prepared = false;
  var resumeAttempts = 0;
  var resumedFrom = 0;
  var resumeWatchdog = null;
  var RESUME_TIMEOUT_MS = 10000;
  var retryCount = 0;
  var retryTimer = null;
  var stateListener = null;
  var lastStateAt = 0;
  var nowPlayingSent = false;
  var trackFinished = false;
  var scrobbled = false;
  var scrobblePending = false;
  var nextScrobbleAttempt = 0;
  var trackStartedAt = 0;
  var playbackGeneration = 0;
  var listenedSeconds = 0;
  var lastObservedPosition = null;
  var pausedPosition = null;
  var lastObservedAt = 0;
  var trackHadSeek = false;
  var listenEventId = null;
  var connectStartedAt = 0;
  var connectPlaying = false;
  var connectWaiting = false;
  audio.addEventListener('playing', function () { connectPlaying = true; });
  audio.addEventListener('pause', function () { connectPlaying = false; });
  // Listen guarda totales acumulados. Navidrome mantiene su reloj y umbral propios.
  var activeSeconds = 0;
  var activePosition = null;
  var activeAt = 0;
  var savedSeconds = 0;
  var listenRetryAfter = 0;
  var currentLyrics = null;
  var lyricsStatus = 'empty';
  var plainLyrics = '';
  var lyricNodes = [];
  var activeLyricIndex = -1;
  var sleepTimer = root.SonarisSleepTimer ? root.SonarisSleepTimer.create({
    player: {
      // Reconectando el <audio> está en pausa, pero volverá a sonar solo.
      isPlaying: function () { return loaded && (!audio.paused || wantsPlaying); },
      pause: function () { sleepHold = true; pause(); }
    }
  }) : null;

  function setMessage(text) {
    if (playbackMessageTimer !== null) {
      root.clearTimeout(playbackMessageTimer);
      playbackMessageTimer = null;
    }
    message.textContent = text || '';
    message.hidden = !text;
    if (!text) return;
    playbackMessageTimer = root.setTimeout(function () {
      playbackMessageTimer = null;
      message.textContent = '';
      message.hidden = true;
    }, PLAYBACK_MESSAGE_DURATION_MS);
  }
  function setPlayButton(isPlaying) {
    [playButton, fullPlayButton].forEach(function (button) {
      button.setAttribute('data-playing', String(Boolean(isPlaying)));
      button.setAttribute('aria-label', isPlaying ? 'Pausar' : 'Reproducir');
      button.setAttribute('title', isPlaying ? 'Pausar' : 'Reproducir');
    });
    if (playStateListener) playStateListener(Boolean(isPlaying));
  }

  function currentSource() { return sourceList[sourceIndex] || null; }

  function trackDuration() {
    return Math.max(0, Number(currentTrack && currentTrack.duration) || 0);
  }

  // En una transcodificación el reproductor no conoce la duración real: vale la de Navidrome.
  function getDuration() {
    var source = currentSource();
    var known = loaded && isFinite(audio.duration) && audio.duration > 0;
    if (source && source.transcoded && trackDuration()) return trackDuration();
    // Un Ogg/Opus puede dar una duración equivocada.
    if (/^(opus|ogg|oga)$/i.test(currentTrack && currentTrack.suffix) && trackDuration() &&
        (!known || Math.abs(audio.duration + streamOffset - trackDuration()) > 5)) return trackDuration();
    return known ? audio.duration + streamOffset : trackDuration();
  }

  function currentPosition() {
    return streamOffset + Math.max(0, Number(audio.currentTime) || 0);
  }

  function emitState(force) {
    if (!stateListener) return;
    var now = Date.now();
    if (!force && now - lastStateAt < 5000) return;
    lastStateAt = now;
    stateListener(snapshot());
  }

  function showSeekPreview(value) {
    var fraction = Math.max(0, Math.min(1000, Number(value) || 0)) / 1000;
    var duration = getDuration();
    var previewPosition = duration * fraction;
    seekBar.value = String(Math.round(fraction * 1000));
    fullSeekBar.value = seekBar.value;
    seekBar.style.setProperty('--seek-progress', fraction * 100 + '%');
    fullSeekBar.style.setProperty('--seek-progress', fraction * 100 + '%');
    elapsedLabel.textContent = clock(previewPosition);
    document.getElementById('full-elapsed').textContent = clock(previewPosition);
    timeLabel.textContent = clock(duration);
  }

  function bindSeekBar(control) {
    ['pointerdown', 'mousedown', 'touchstart', 'keydown'].forEach(function (eventName) {
      control.addEventListener(eventName, function () {
        activeSeekBar = control;
        control._seekStartValue = control.value;
      });
    });
    control.addEventListener('input', function () {
      activeSeekBar = control;
      showSeekPreview(control.value);
    });
    control.addEventListener('change', function () {
      if (activeSeekBar !== control) return;
      seek(control.value);
      activeSeekBar = null;
      showSeekPreview(control.value);
    });
    ['pointerup', 'mouseup', 'touchend', 'touchcancel'].forEach(function (eventName) {
      control.addEventListener(eventName, function () {
        if (activeSeekBar !== control) return;
        if (String(control.value) !== String(control._seekStartValue)) {
          seek(control.value);
          showSeekPreview(control.value);
        } else {
          updateProgress(positionSeconds, getDuration());
        }
        activeSeekBar = null;
      });
    });
  }

  function paintBarArt(source) {
    if (!bar || !bar.style || typeof bar.style.setProperty !== 'function') return;
    bar.style.setProperty('--player-art',
      source ? 'url("' + String(source).replace(/"/g, '%22') + '")' : 'none');
  }

  function setCoverImage(image, id, size) {
    image._coverGeneration = (image._coverGeneration || 0) + 1;
    var generation = image._coverGeneration;
    var refreshed = false;
    image.hidden = false;
    image.classList.remove('cover-fallback');
    if (image === cover) paintBarArt('');
    image.onload = function () {
      if (generation !== image._coverGeneration) return;
      image.classList.remove('cover-fallback');
      if (image === cover) paintBarArt(image.src);
    };
    image.onerror = function () {
      if (generation !== image._coverGeneration) return;
      if (id && currentApi && typeof currentApi.coverUrl === 'function' && !refreshed) {
        refreshed = true;
        image.src = currentApi.coverUrl(id, size, true);
        return;
      }
      image.onerror = null;
      image.removeAttribute('src');
      image.classList.add('cover-fallback');
    };
    if (id && currentApi) {
      image.src = currentApi.coverUrl(id, size);
    } else {
      image.removeAttribute('src');
      image.classList.add('cover-fallback');
    }
  }

  function clock(seconds) {
    seconds = Math.max(0, Math.floor(seconds || 0));
    return Math.floor(seconds / 60) + ':' + ('0' + (seconds % 60)).slice(-2);
  }

  function updateProgress(position, duration) {
    position = Math.max(0, Number(position) || 0);
    duration = Math.max(0, Number(duration) || 0);
    positionSeconds = position;
    accumulatePlayedSeconds(position);
    if (!activeSeekBar) {
      seekBar.value = duration ? Math.round((position / duration) * 1000) : 0;
      fullSeekBar.value = seekBar.value;
      seekBar.style.setProperty('--seek-progress', (duration ? position / duration * 100 : 0) + '%');
      fullSeekBar.style.setProperty('--seek-progress', (duration ? position / duration * 100 : 0) + '%');
      elapsedLabel.textContent = clock(position);
      document.getElementById('full-elapsed').textContent = clock(position);
      document.getElementById('full-duration').textContent = clock(duration);
      timeLabel.textContent = clock(duration);
    }
    updateActiveLyric(position);
    maybeScrobble(position, duration, false);
  }

  function updateActiveLyric(position) {
    if (!currentLyrics || !currentLyrics.lines.length) return;
    var index = root.SonarisKVLyrics.activeLine(currentLyrics.lines, position);
    if (index === activeLyricIndex) return;
    if (activeLyricIndex >= 0 && lyricNodes[activeLyricIndex]) {
      lyricNodes[activeLyricIndex].className = 'lyrics-line';
    }
    activeLyricIndex = index;
    notifyLyrics();
    if (index < 0 || !lyricNodes[index]) return;
    lyricNodes[index].className = 'lyrics-line is-current';
    scrollToLyric();
  }

  // Bajo la portada el verso actual va en el centro; en la letra completa, más arriba.
  function scrollToLyric() {
    var active = lyricNodes[activeLyricIndex];
    if (!active) return;
    var panel = document.getElementById('full-player');
    var above = panel.getAttribute('data-pane') === 'lyrics' ?
      (lyricsContent.clientHeight - (active.offsetHeight || 0)) / 2 : lyricsContent.clientHeight / 3;
    lyricsContent.scrollTop = Math.max(0, active.offsetTop - lyricsContent.offsetTop - above);
  }

  if (root.SonarisQuality && root.SonarisQuality.subscribe) {
    root.SonarisQuality.subscribe(function () {
      if (!lyricsSkipped || !currentTrack) return;
      root.SonarisQuality.lyricsOnline().then(function (online) {
        if (online && lyricsSkipped) loadLyrics(currentTrack, playbackGeneration);
      });
    });
  }

  function loadLyrics(track, generation) {
    currentLyrics = null;
    plainLyrics = '';
    lyricNodes = [];
    activeLyricIndex = -1;
    lyricsStatus = track ? 'loading' : 'empty';
    lyricsSkipped = false;
    lyricsContent.textContent = track ? 'Buscando letras automáticamente…' : '';
    notifyLyrics();
    if (!track) return;
    if (!lyricsService) {
      lyricsStatus = 'unavailable';
      lyricsContent.textContent = 'Las letras no están disponibles en esta versión.';
      notifyLyrics();
      return;
    }
    lyricsService.get(track, currentApi).then(function (result) {
      if (generation !== playbackGeneration || currentTrack !== track) return;
      lyricsContent.textContent = '';
      lyricsSkipped = Boolean(result.onlineSkipped);
      if (result.instrumental) {
        lyricsStatus = 'instrumental';
        lyricsContent.textContent = 'Canción instrumental.';
        notifyLyrics();
        return;
      }
      var lines = root.SonarisKVLyrics.parseLrc(result.syncedLyrics);
      if (lines.length) {
        currentLyrics = { lines: lines };
        lyricsStatus = 'synced';
        lines.forEach(function (line) {
          var element = document.createElement('span');
          element.className = 'lyrics-line';
          element.textContent = line.text || '\u00a0';
          if (element.addEventListener) {
            element.addEventListener('click', function () { seekToPosition(line.time); });
          }
          lyricsContent.appendChild(element);
          lyricNodes.push(element);
        });
        notifyLyrics();
        updateActiveLyric(positionSeconds);
      } else if (result.plainLyrics) {
        lyricsStatus = 'plain';
        plainLyrics = result.plainLyrics;
        lyricsContent.textContent = result.plainLyrics;
        notifyLyrics();
      } else if (result.unavailableSources && result.unavailableSources.length) {
        lyricsStatus = 'unavailable';
        lyricsContent.textContent = 'No se pudieron consultar todas las fuentes de letras.';
        notifyLyrics();
      } else {
        lyricsStatus = 'unavailable';
        lyricsContent.textContent = result.onlineSkipped ?
          'Tu servidor no tiene esta letra. Sin tu Wi-Fi no se busca en internet.' :
          'No hay letras disponibles para esta canción.';
        notifyLyrics();
      }
    }).catch(function () {
      if (generation === playbackGeneration && currentTrack === track) {
        lyricsStatus = 'unavailable';
        lyricsContent.textContent = 'No se pudieron obtener las letras en este momento.';
        notifyLyrics();
      }
    });
  }

  function maybeScrobble(position, duration, completed) {
    if (!currentTrack) return;
    duration = duration > 0 ? duration : getDuration();
    if (completed && trackStartedAt) countListenTime(position);
    submitListenScrobble(duration, completed);
    if (completed && !trackHadSeek && duration > 0) listenedSeconds = Math.max(listenedSeconds, duration);
    if (duration <= 0 || listenedSeconds < Math.min(duration / 2, 240)) return;

    if (connectWaiting || scrobbled || scrobblePending || Date.now() < nextScrobbleAttempt) return;

    var trackId = currentTrack.id;
    var generation = playbackGeneration;
    scrobblePending = true;
    nextScrobbleAttempt = Date.now() + 30000;
    var startedAt = trackStartedAt || Date.now();
    currentApi.scrobble(trackId, startedAt, true).then(function () {
      if (generation !== playbackGeneration) return;
      scrobbled = true;
      setMessage('Escucha registrada en Navidrome');
    }).catch(function (error) {
      if (generation !== playbackGeneration) return;
      // Sin conexión con una canción descargada: se guarda y se envía al volver.
      if (playingDownload() && error.subsonicCode === undefined && !error.status) {
        root.SonarisDownloads.keepScrobble(trackId, startedAt);
        scrobbled = true;
        setMessage('Sin conexión: la escucha se registrará después');
        return;
      }
      setMessage('No se pudo registrar la escucha: ' + error.message);
    }).then(function () {
      if (generation === playbackGeneration) scrobblePending = false;
    });
  }

  function startPlaybackClock(position) {
    trackStartedAt = connectStartedAt || Date.now();
    connectStartedAt = 0;
    lastObservedPosition = Math.max(0, Number(position) || 0);
    lastObservedAt = Date.now();
    activePosition = lastObservedPosition;
    activeAt = lastObservedAt;
    // Entrar a mitad de canción (Ritmo) no permite acreditarla entera al terminar.
    if (lastObservedPosition > 1) trackHadSeek = true;
  }

  function countListenTime(position) {
    var now = Date.now();
    if (activePosition !== null && trackStartedAt && isFinite(position)) {
      var delta = position - activePosition;
      // No contar saltos, el tiempo en pausa ni los cortes de red.
      if (delta > 0 && delta <= Math.max(1.25, (now - activeAt) / 1000 * 1.1 + 0.25)) {
        activeSeconds += delta;
      }
    }
    activePosition = position;
    activeAt = now;
  }

  function saveListenTime() {
    if (!currentTrack || !trackStartedAt) return;
    if (loaded && !audio.seeking && (!audio.paused || audio.ended)) countListenTime(currentPosition());
    submitListenScrobble(getDuration(), true);
  }

  function accumulatePlayedSeconds(position) {
    var now = Date.now();
    var playing = loaded && !audio.paused;
    if ((playing || audio.ended) && trackStartedAt) countListenTime(position);
    else activePosition = null;
    if (!playing || !trackStartedAt) {
      var previous = lastObservedPosition !== null ? lastObservedPosition : pausedPosition;
      if (previous !== null) {
        if (Math.abs(position - previous) > 3) trackHadSeek = true;
        pausedPosition = position;
      }
      lastObservedPosition = null;
      lastObservedAt = now;
      return;
    }

    pausedPosition = null;
    if (lastObservedPosition !== null) {
      var positionDelta = position - lastObservedPosition;
      var elapsed = Math.max(0, (now - lastObservedAt) / 1000);
      if (positionDelta > 0 && positionDelta <= Math.max(3, elapsed * 2.5)) {
        listenedSeconds += positionDelta;
      } else if (positionDelta < 0 || positionDelta > Math.max(3, elapsed * 2.5)) {
        trackHadSeek = true;
      }
    }
    lastObservedPosition = position;
    lastObservedAt = now;
  }

  function createEventId() {
    var bytes = new Uint8Array(16);
    var secureRandomAvailable = false;
    if (root.crypto && root.crypto.getRandomValues) {
      try {
        root.crypto.getRandomValues(bytes);
        secureRandomAvailable = true;
      } catch (error) {
        secureRandomAvailable = false;
      }
    }
    if (!secureRandomAvailable) {
      for (var index = 0; index < bytes.length; index += 1) {
        bytes[index] = Math.floor(Math.random() * 256);
      }
    }
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    var hex = Array.prototype.map.call(bytes, function (value) {
      return ('0' + value.toString(16)).slice(-2);
    }).join('');
    return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) +
      '-' + hex.slice(16, 20) + '-' + hex.slice(20);
  }

  function submitListenScrobble(duration, flush) {
    // Más de 20 minutos no es una canción: Listen no la guarda.
    // No redondear 29,9 s hasta el umbral. Al cerrar sí conservar el último segundo.
    var seconds = Math.min(86400, flush && activeSeconds >= 30 ?
      Math.round(activeSeconds) : Math.floor(activeSeconds + 0.000001));
    if (!(duration > 0) || Math.round(duration) > 1200 || activeSeconds < 30 ||
        seconds <= savedSeconds || (!flush && savedSeconds && seconds < savedSeconds + 15) ||
        !root.SonarisListen || typeof root.SonarisListen.submit !== 'function') return;
    if (!flush && Date.now() < listenRetryAfter) return;
    var previous = savedSeconds;
    savedSeconds = seconds;
    var track = currentTrack;
    var generation = playbackGeneration;
    root.SonarisListen.submit({
      event_id: listenEventId,
      progress: true,
      track_id: String(track.id),
      title: track.title || 'Canción sin título',
      artist: track.artist || 'Artista desconocido',
      main_artist: track.artists && track.artists[0] && track.artists[0].name || null,
      album: track.album || '',
      artist_id: track.artistId ? String(track.artistId) : null,
      album_id: track.albumId ? String(track.albumId) : null,
      version: track.version || null,
      duration_seconds: Math.max(1, Math.round(duration)),
      listened_seconds: seconds,
      started_at: new Date(trackStartedAt || Date.now()).toISOString(),
      scrobbled_at: new Date(Math.max(Date.now(), trackStartedAt || 0)).toISOString()
    }).then(function (status) {
      if (generation !== playbackGeneration) return;
      if (status && status.error && root.console && typeof root.console.warn === 'function') {
        root.console.warn('La escucha quedó pendiente de sincronización con Sonaris Listen.', status.error);
      }
    }).catch(function (error) {
      if (generation !== playbackGeneration || savedSeconds !== seconds) return;
      savedSeconds = previous;
      listenRetryAfter = Date.now() + 5000;
      setMessage('No se pudo guardar la escucha: ' + error.message);
    });
  }

  function reportNowPlaying() {
    if (!currentTrack || !currentApi || nowPlayingSent) return;
    nowPlayingSent = true;
    var generation = playbackGeneration;
    currentApi.scrobble(currentTrack.id, trackStartedAt || Date.now(), false).catch(function (error) {
      if (generation !== playbackGeneration || playingDownload()) return;
      setMessage('Navidrome no pudo actualizar la reproducción: ' + error.message);
    });
  }

  function playingDownload() {
    var source = currentSource();
    return Boolean(source && source.url && root.SonarisDownloads);
  }

  // Se descargó o se borró algo: lo que aún no ha empezado usa la fuente nueva.
  function refreshSources() {
    if (!currentApi) return;
    if (currentTrack && !loaded) {
      sourceList = Quality.sources(currentTrack, canPlayType);
      sourceIndex = 0;
      showSourceLabel();
    }
    if (prepared) syncNext();
    syncPreload();
  }

  function showPlaybackError(error) {
    var detail = error && error.message ? error.message : String(error || 'Error desconocido');
    setPlayButton(false);
    setMessage('No se pudo reproducir: ' + detail);
  }

  function showSourceLabel() {
    if (!qualityLabel) return;
    var source = currentSource();
    qualityLabel.textContent = source ? source.label : '';
  }

  function streamAddress(trackId, source, offset) {
    // Una canción descargada es un archivo del móvil.
    if (source.url) return source.url;
    var params = {};
    Object.keys(source.params).forEach(function (key) { params[key] = source.params[key]; });
    if (offset > 0) params.timeOffset = offset;
    return currentApi.streamUrl(trackId, params);
  }

  // Identifica una petición de audio aunque la dirección cambie de sal.
  function mediaKey(track, source, offset) {
    return track.id + '|' + JSON.stringify(source.params) + '|' + offset;
  }

  // startAt en segundos. Una transcodificación nueva no admite saltos por rangos,
  // así que se pide al servidor que empiece en ese punto (timeOffset).
  function loadAudio(startAt, autoplay) {
    var source = currentSource();
    var token = ++loadToken;
    if (retryTimer !== null) root.clearTimeout(retryTimer);
    retryTimer = null;
    loaded = true;
    startAt = Math.max(0, Number(startAt) || 0);
    streamOffset = source.transcoded ? Math.floor(startAt) : 0;
    pendingSeek = source.transcoded ? 0 : startAt;
    reloading = startAt > 0;
    lastObservedPosition = null;
    wantsPlaying = autoplay;
    audio.preload = 'auto';
    audio.mediaKey = mediaKey(currentTrack, source, streamOffset);
    audio.offset = streamOffset;
    audio.trackSeconds = trackDuration();
    audio.src = streamAddress(currentTrack.id, source, streamOffset);
    // ExoPlayer puede empezar directamente en el punto pedido.
    if (audio.isNative && pendingSeek) {
      audio.currentTime = pendingSeek;
      pendingSeek = 0;
    }
    showSourceLabel();
    clearResumeWatchdog();
    if (!autoplay) {
      audio.load();
      setPlayButton(false);
      setMessage('');
      return;
    }
    requestPlay(startAt);
  }

  function clearResumeWatchdog() {
    if (resumeWatchdog !== null) root.clearTimeout(resumeWatchdog);
    resumeWatchdog = null;
  }

  function requestPlay(startAt) {
    var token = loadToken;
    if (Media) Media.prepare();
    audio.play().then(function () {
      if (token !== loadToken) return;
      clearResumeWatchdog();
      var sync = synchronizedPlayback;
      synchronizedPlayback = null;
      if (sync) {
        // El audio arranca donde se pidió; si la carga tardó más de 2 s, se recupera ese retraso.
        var wanted = syncPosition(sync);
        if (sync.isPlaying && wanted - sync.startedAt > 2) seekMedia(wanted);
        if (!sync.isPlaying) audio.pause();
      }
      if (!clockStarted) {
        clockStarted = true;
        startPlaybackClock(sync ? sync.positionSeconds : startAt);
        reportNowPlaying();
      }
      setPlayButton(!sync || sync.isPlaying);
      setMessage('');
    }).catch(function (error) {
      if (token !== loadToken) return;
      clearResumeWatchdog();
      // AbortError: una pausa u otra carga interrumpió el arranque. No es un fallo.
      if (error && error.name === 'AbortError') {
        if (audio.paused) setPlayButton(false);
        return;
      }
      if (error && error.name === 'NotAllowedError') {
        setPlayButton(false);
        setMessage('Toca reproducir para continuar');
        return;
      }
      // Un formato rechazado llega también como evento «error», que prueba el siguiente.
      if (!error || error.name !== 'NotSupportedError') showPlaybackError(error);
    });
  }

  // Salta dentro de lo descargado o vuelve a pedir la canción desde ese segundo.
  function seekMedia(target) {
    var source = currentSource();
    if (!source || !source.transcoded) {
      if (audio.duration) audio.currentTime = Math.max(0, target);
      else pendingSeek = Math.max(0, target);
      return;
    }
    var relative = target - streamOffset;
    var ranges = audio.seekable;
    for (var index = 0; ranges && index < ranges.length; index += 1) {
      if (relative >= ranges.start(index) && relative <= ranges.end(index) &&
          isFinite(ranges.end(index))) {
        audio.currentTime = relative;
        return;
      }
    }
    loadAudio(target, !audio.paused || wantsPlaying);
  }

  function canPlayType(type) {
    return typeof audio.canPlayType === 'function' ? audio.canPlayType(type) : '';
  }

  // Cambia de calidad sin perder el punto de la canción.
  function applyQuality() {
    if (!currentTrack || !currentApi) return false;
    var next = Quality.sources(currentTrack, canPlayType);
    var source = currentSource();
    if (source && JSON.stringify(source.params) === JSON.stringify(next[0].params)) return false;
    var playing = loaded && (!audio.paused || wantsPlaying);
    var position = positionSeconds;
    sourceList = next;
    sourceIndex = 0;
    if (loaded) loadAudio(position, playing);
    else showSourceLabel();
    return true;
  }

  // La música pasa a otra salida (la tele o el móvil): se vuelve a pedir allí lo
  // que sonaba, desde el mismo punto.
  function changeOutput(swap, forcePaused) {
    var playing = !forcePaused && loaded && (!audio.paused || wantsPlaying);
    var position = positionSeconds;
    swap();
    prepared = false;
    if (!currentTrack || !currentApi) return;
    sourceList = Quality.sources(currentTrack, canPlayType);
    sourceIndex = 0;
    if (loaded) loadAudio(position, playing);
    else showSourceLabel();
  }

  // true si lo que suena no es lo que pide el ajuste actual.
  function qualityPending() {
    if (!loaded || !currentTrack) return false;
    var wanted = Quality.sources(currentTrack, canPlayType)[0];
    return JSON.stringify(currentSource().params) !== JSON.stringify(wanted.params);
  }

  function scheduleRetry() {
    if (retryTimer !== null) return;
    var delays = [1000, 3000, 8000, 15000];
    if (retryCount >= delays.length) {
      setPlayButton(false);
      setMessage('Sin conexión con el servidor. Toca reproducir para reintentar.');
      loaded = false;
      retryCount = 0;
      emitState(true);
      return;
    }
    setMessage('Reconectando…');
    retryTimer = root.setTimeout(retryNow, delays[retryCount]);
    retryCount += 1;
  }

  function retryNow() {
    if (retryTimer !== null) root.clearTimeout(retryTimer);
    retryTimer = null;
    if (sleepTimer) sleepTimer.check();
    if (currentTrack && wantsPlaying) loadAudio(positionSeconds, true);
  }

  function handleAudioError() {
    if (!currentTrack || !loaded) return;
    var code = audio.error ? audio.error.code : 0;
    var source = currentSource();
    var offline = root.navigator && root.navigator.onLine === false;
    if (source && source.transcoded && trackDuration() && positionSeconds > trackDuration() - 3) {
      completeTrack();
      return;
    }
    if (code === 2 || offline) {
      if (Quality.reportStall()) {
        sourceList = Quality.sources(currentTrack, canPlayType);
        sourceIndex = 0;
      }
      scheduleRetry();
    } else if ((code === 3 || code === 4) && sourceIndex + 1 < sourceList.length) {
      sourceIndex += 1;
      setMessage('Probando otro formato (' + currentSource().label + ')…');
      loadAudio(positionSeconds, wantsPlaying);
    } else {
      showPlaybackError(new Error('Error de audio ' + code));
    }
  }

  // Antes de terminar: se comprueba la red y se prepara la siguiente canción.
  function upcomingTrack() {
    if (!prepared || !loaded || playbackLocked || queue[queueIndex] !== currentTrack) return null;
    if (sleepTimer && sleepTimer.getState().endOfTrack) return null;
    if (repeat === 'one') return currentTrack;
    if (queueIndex + 1 < queue.length) return queue[queueIndex + 1];
    return repeat === 'all' ? queue[0] : null;
  }

  // Deja la siguiente canción en ExoPlayer para encadenarla sin silencio, también
  // con la pantalla apagada. Se llama de nuevo si cambia lo que viene después.
  function syncNext() {
    // Con la cola a medio cambiar (aún no ha arrancado la canción nueva) no se toca.
    if (!audio.setNext || (prepared && queue[queueIndex] !== currentTrack)) return;
    var track = upcomingTrack();
    if (!track) {
      audio.setNext(null);
      return;
    }
    var source = Quality.sources(track, canPlayType)[0];
    var coverArt = track.coverArt || track.albumId;
    audio.setNext({
      key: mediaKey(track, source, 0),
      url: streamAddress(track.id, source, 0),
      seconds: Number(track.duration) || 0,
      metadata: Media && Media.describe ? Media.describe(track,
        coverArt ? [{ src: currentApi.coverUrl(coverArt, 512) }] : []) : null
    });
  }

  var PRELOAD_AHEAD = 3;
  var preloadAt = 0;

  // Las próximas de la cola, con la calidad que se usaría al reproducirlas.
  function syncPreload() {
    if (!audio.prefetch || !currentApi || queueIndex < 0) return;
    preloadAt = Date.now();
    var items = [];
    var ahead = Quality.getState().preload ? PRELOAD_AHEAD : 0;
    for (var step = 1; step <= ahead; step += 1) {
      var index = queueIndex + step;
      if (index >= queue.length) {
        if (repeat !== 'all') break;
        index %= queue.length;
      }
      var track = queue[index];
      if (!track || !track.id || track === currentTrack) continue;
      var source = Quality.sources(track, canPlayType)[0];
      if (source.url) continue;
      items.push({ key: mediaKey(track, source, 0), url: streamAddress(track.id, source, 0) });
    }
    audio.prefetch(items);
  }

  function prepareNext() {
    if (prepared) return;
    prepared = true;
    syncNext();
    var upcoming = queue[queueIndex + 1];
    var api = currentApi;
    Quality.refresh(false).then(function () {
      if (!upcoming || api !== currentApi) return;
      var source = Quality.sources(upcoming, canPlayType)[0];
      if (source.transcoded) {
        Quality.warm(upcoming.id + JSON.stringify(source.params), streamAddress(upcoming.id, source, 0));
      }
    });
  }

  function updateTrackDisplay(track) {
    var trackTitle = track.title || 'Canción sin título';
    title.textContent = trackTitle;
    title.setAttribute('aria-label', 'Abrir Canción actual: ' + trackTitle);
    cover.setAttribute('aria-label', 'Abrir Canción actual: ' + trackTitle);
    artist.textContent = track.artist || '';
    artist.hidden = !track.artist;
    artist.disabled = !track.artistId;
    album.textContent = track.album || '';
    album.hidden = !track.album;
    album.disabled = !track.albumId;
    fullArtist.textContent = track.artist || '';
    fullArtist.hidden = !track.artist;
    fullArtist.disabled = !track.artistId;
    fullAlbum.textContent = track.album || '';
    fullAlbum.hidden = !track.album;
    fullAlbum.disabled = !track.albumId;
    var coverArt = track.coverArt || track.albumId;
    setCoverImage(cover, coverArt, 160);
    setCoverImage(fullCover, coverArt, 700);
    if (Media) {
      Media.setTrack(track.id ? track : null, coverArt && currentApi ? [96, 256, 512].map(function (size) {
        return { src: currentApi.coverUrl(coverArt, size), size: size };
      }) : []);
    }
    document.getElementById('full-player-title').textContent = track.title || 'Canción sin título';
    lyricsContent.textContent = '';
  }

  function refreshQueueState() {
    queue = currentQueueEntry ? [currentQueueEntry.track] : [];
    pendingQueue.forEach(function (entry) { queue.push(entry.track); });
    queueIndex = currentQueueEntry ? 0 : -1;
  }

  function makeQueueEntries(tracks) {
    return (tracks || []).map(function (track, index) {
      return { id: ++queueEntryId, track: track, sourceIndex: index };
    });
  }

  function shuffleEntries(entries) {
    var shuffled = entries.slice();
    for (var index = shuffled.length - 1; index > 0; index -= 1) {
      var randomIndex = Math.floor(Math.random() * (index + 1));
      var value = shuffled[index];
      shuffled[index] = shuffled[randomIndex];
      shuffled[randomIndex] = value;
    }
    return shuffled;
  }

  function orderEntriesByTemplate(template, entries) {
    var remaining = entries.slice();
    var ordered = [];
    (template || []).forEach(function (entry) {
      for (var index = 0; index < remaining.length; index += 1) {
        if (remaining[index].id !== entry.id) continue;
        ordered.push(remaining.splice(index, 1)[0]);
        break;
      }
    });
    return ordered.concat(remaining);
  }

  function queueEntryIds(entries) {
    var ids = Object.create(null);
    (entries || []).forEach(function (entry) { ids[entry.id] = true; });
    return ids;
  }

  function rememberPlayed(entry) {
    if (!entry || playedQueueEntries.some(function (played) { return played.id === entry.id; })) return;
    playedQueueEntries.push(entry);
  }

  function collectPendingFromOriginal() {
    var candidates = pendingQueue.slice();
    var queuedIds = queueEntryIds(candidates);
    var playedIds = queueEntryIds(playedQueueEntries);
    var removedIds = queueEntryIds(removedQueueEntries);
    originalQueue.forEach(function (entry) {
      if (currentQueueEntry && entry.id === currentQueueEntry.id) return;
      if (queuedIds[entry.id] || playedIds[entry.id] || removedIds[entry.id]) return;
      candidates.push(entry);
      queuedIds[entry.id] = true;
    });
    return candidates;
  }

  function pendingInCollectionOrder() {
    var pending = collectPendingFromOriginal();
    var currentSourceIndex = currentQueueEntry ? currentQueueEntry.sourceIndex : null;
    if (currentSourceIndex === null || currentSourceIndex < 0) {
      return orderEntriesByTemplate(originalQueue, pending);
    }

    var wrapsPlaylist = repeat === 'all';
    pending = pending.filter(function (entry) {
      if (entry.sourceIndex === null) return true;
      return entry.sourceIndex > currentSourceIndex ||
        (wrapsPlaylist && entry.sourceIndex < currentSourceIndex);
    });
    var template = originalQueue.slice(currentSourceIndex + 1);
    if (wrapsPlaylist) template = template.concat(originalQueue.slice(0, currentSourceIndex));
    return orderEntriesByTemplate(template, pending);
  }

  function repeatCycleEntries() {
    var removedIds = queueEntryIds(removedQueueEntries);
    var entries;
    if (shuffle) {
      entries = previousQueueEntries.concat(currentQueueEntry ? [currentQueueEntry] : []);
    } else {
      entries = originalQueue.slice();
      var knownIds = queueEntryIds(entries);
      previousQueueEntries.concat(currentQueueEntry ? [currentQueueEntry] : []).forEach(function (entry) {
        if (entry.sourceIndex !== null || knownIds[entry.id]) return;
        entries.push(entry);
        knownIds[entry.id] = true;
      });
    }
    return entries.filter(function (entry) { return !removedIds[entry.id]; });
  }
  var queueRevision = 0;
  function notifyQueue() {
    queueRevision += 1;
    refreshQueueState();
    if (queueListener) queueListener(pendingQueue.map(function (entry) { return entry.track; }), -1);
    if (prepared) syncNext();
    emitState(true);
  }

  function notifyPlayback() {
    if (playbackListener) playbackListener(currentTrack, recentTracks.slice());
  }

  function notifyLyrics() {
    if (!lyricsListener) return;
    lyricsListener({
      track: currentTrack,
      lines: currentLyrics ? currentLyrics.lines : [],
      activeIndex: activeLyricIndex,
      plainLyrics: plainLyrics,
      status: lyricsStatus
    });
  }

  // Deja una canción lista en pantalla sin descargar nada todavía.
  function prepareTrack(track, syncState) {
    saveListenTime();
    playbackGeneration += 1;
    currentTrack = track;
    synchronizedPlayback = syncState || null;
    nowPlayingSent = false;
    trackFinished = false;
    scrobbled = false;
    scrobblePending = false;
    nextScrobbleAttempt = 0;
    trackStartedAt = 0;
    clockStarted = false;
    listenedSeconds = 0;
    lastObservedPosition = null;
    pausedPosition = null;
    lastObservedAt = 0;
    trackHadSeek = false;
    connectPlaying = false;
    connectWaiting = Boolean(syncState && syncState.waitForSource);
    var relay = syncState && syncState.connect;
    connectStartedAt = relay && Number(relay.started) || 0;
    listenEventId = relay ? relay.event : createEventId();
    activeSeconds = 0;
    activePosition = null;
    savedSeconds = 0;
    if (relay) {
      activeSeconds = Number(relay.active) || 0;
      savedSeconds = Number(relay.saved) || 0;
      listenedSeconds = Number(relay.listened) || 0;
      scrobbled = Boolean(relay.scrobbled);
    }
    listenRetryAfter = 0;
    activeSeekBar = null;
    prepared = false;
    resumeAttempts = 0;
    resumedFrom = 0;
    retryCount = 0;
    streamOffset = 0;
    sourceList = Quality.sources(track, canPlayType);
    sourceIndex = 0;
    if (track.id && (!recentTracks.length || recentTracks[0].id !== track.id)) {
      recentTracks.unshift(track);
      if (recentTracks.length > 12) recentTracks.length = 12;
    }
    notifyPlayback();
    positionSeconds = 0;
    bar.hidden = false;
    updateTrackDisplay(track);
    loadLyrics(track, playbackGeneration);
    paintProgress(0, track.duration);
  }

  function paintProgress(position, duration) {
    duration = Math.max(0, Number(duration) || 0);
    var percent = duration ? Math.min(100, position / duration * 100) : 0;
    seekBar.value = String(Math.round(percent * 10));
    fullSeekBar.value = seekBar.value;
    seekBar.style.setProperty('--seek-progress', percent + '%');
    fullSeekBar.style.setProperty('--seek-progress', percent + '%');
    timeLabel.textContent = clock(duration);
    elapsedLabel.textContent = clock(position);
    document.getElementById('full-elapsed').textContent = clock(position);
    document.getElementById('full-duration').textContent = clock(duration);
  }

  // Posición del anfitrión según el estado recibido, sumando lo que ha tardado en usarse.
  function syncPosition(sync) {
    var waited = sync.isPlaying ? Math.max(0, Date.now() - sync.createdAt) / 1000 : 0;
    return sync.positionSeconds + waited;
  }

  function syncStartPosition(sync) {
    if (!sync) return 0;
    sync.startedAt = syncPosition(sync);
    return sync.startedAt;
  }

  function startTrack(track, syncState) {
    // Sin sesión (aún no se ha reproducido nada o ya se desconectó) no hay de dónde pedir el audio.
    if (!track || !currentApi) return;
    prepareTrack(track, syncState);
    syncRef = syncState ? { position: syncState.positionSeconds, at: syncState.createdAt || Date.now(), playing: syncState.isPlaying } : null;
    setSyncRate(1);
    setMessage('Preparando reproducción…');
    // Con el temporizador cumplido se carga la canción, pero no suena sola.
    // En Ritmo se pide el audio ya desde el punto del anfitrión: pedirlo desde 0 y saltar después
    // reconecta el audio (AAC) y deja un hueco sin sonido.
    loadAudio(syncStartPosition(syncState), !sleepHold);
    emitState(true);
  }

  // Quien pide música a mano anula un temporizador ya cumplido.
  function userIntent() {
    sleepHold = false;
    if (sleepTimer) sleepTimer.userPlay();
  }

  function play(track, api) {
    playQueue([track], api, 0);
  }

  function playQueue(tracks, api, startIndex, shuffleFromBeginning) {
    if (playbackLocked || !api) return;
    userIntent();
    currentApi = api;
    originalQueue = makeQueueEntries(tracks);
    if (!originalQueue.length) {
      currentQueueEntry = null;
      pendingQueue = [];
      previousQueueEntries = [];
      playedQueueEntries = [];
      removedQueueEntries = [];
      notifyQueue();
      return;
    }

    var requestedIndex = Math.max(0,
      Math.min(Math.floor(Number(startIndex) || 0), originalQueue.length - 1));
    var randomizedStart = Boolean(shuffleFromBeginning && shuffle);
    if (randomizedStart) {
      var firstRun = shuffleEntries(originalQueue);
      currentQueueEntry = firstRun[0];
      pendingQueue = firstRun.slice(1);
      previousQueueEntries = [];
    } else {
      currentQueueEntry = originalQueue[requestedIndex];
      previousQueueEntries = (shuffle || repeat === 'all') ? [] : originalQueue.slice(0, requestedIndex);
      pendingQueue = [];
    }
    playedQueueEntries = [currentQueueEntry];
    removedQueueEntries = [];
    if (!randomizedStart) {
      pendingQueue = shuffle ? shuffleEntries(originalQueue.filter(function (entry) {
        return entry.id !== currentQueueEntry.id;
      })) : pendingInCollectionOrder();
    }
    notifyQueue();
    startTrack(currentQueueEntry.track);
  }

  function playShuffledQueue(tracks, api) {
    if (playbackLocked || !api) return;
    shuffle = true;
    setShuffleButton(true);
    playQueue(tracks, api, 0, true);
  }

  function next(manual) {
    if (playbackLocked) return;
    if (manual) userIntent();
    if (repeat === 'one' && !manual && currentQueueEntry) {
      startTrack(currentQueueEntry.track);
      return;
    }
    if (pendingQueue.length) {
      if (currentQueueEntry) previousQueueEntries.push(currentQueueEntry);
      currentQueueEntry = pendingQueue.shift();
      rememberPlayed(currentQueueEntry);
      notifyQueue();
      startTrack(currentQueueEntry.track);
      return;
    }
    if (repeat === 'all') {
      var cycle = repeatCycleEntries();
      if (cycle.length) {
        currentQueueEntry = cycle[0];
        pendingQueue = cycle.slice(1);
        previousQueueEntries = [];
        playedQueueEntries = [currentQueueEntry];
        notifyQueue();
        startTrack(currentQueueEntry.track);
        return;
      }
    }
    if (manual && wantsPlaying) {
      setMessage('No hay más canciones en la cola');
      return;
    }
    setPlayButton(false);
    setMessage('Reproducción finalizada');
  }

  function previous() {
    if (playbackLocked || (!currentQueueEntry && !pendingQueue.length)) return;
    userIntent();
    if (positionSeconds > 3) {
      seek(0);
      return;
    }
    if (previousQueueEntries.length) {
      var previousEntry = previousQueueEntries.pop();
      if (currentQueueEntry) pendingQueue.unshift(currentQueueEntry);
      currentQueueEntry = previousEntry;
      rememberPlayed(currentQueueEntry);
      notifyQueue();
      startTrack(currentQueueEntry.track);
      return;
    }
    if (repeat === 'all' && currentQueueEntry) {
      var cycle = repeatCycleEntries();
      if (cycle.length > 1) {
        currentQueueEntry = cycle[cycle.length - 1];
        pendingQueue = cycle.slice(0, -1);
        previousQueueEntries = [];
        playedQueueEntries = [currentQueueEntry];
        notifyQueue();
        startTrack(currentQueueEntry.track);
        return;
      }
    }
    if (!currentQueueEntry) {
      if (pendingQueue.length) {
        pendingQueue.unshift(pendingQueue.pop());
        notifyQueue();
      }
      return;
    }
    seek(0);
  }

  function finishTrack() {
    var hasNext = pendingQueue.length > 0 || repeat === 'all';
    if (sleepTimer && sleepTimer.trackEnded()) {
      sleepHold = true;
      wantsPlaying = false;
      setPlayButton(false);
      setMessage('Temporizador: reproducción detenida');
      if (hasNext && repeat !== 'one' && !playbackLocked) cue(pendingQueue.length ? 1 : 0);
      return;
    }
    if (repeat === 'one' && currentQueueEntry) {
      startTrack(currentQueueEntry.track);
      return;
    }
    if (pendingQueue.length || repeat === 'all') {
      next(false);
      return;
    }
    trackFinished = true;
    setPlayButton(false);
    setMessage('Reproducción finalizada');
    emitState(true);
  }

  function completeTrack() {
    maybeScrobble(positionSeconds, getDuration(), true);
    finishTrack();
  }

  function cue(index) {
    if (index > 0 && index <= pendingQueue.length) {
      if (currentQueueEntry) previousQueueEntries.push(currentQueueEntry);
      currentQueueEntry = pendingQueue.splice(index - 1, 1)[0];
      rememberPlayed(currentQueueEntry);
    } else if (index === 0 && repeat === 'all') {
      var cycle = repeatCycleEntries();
      if (cycle.length) {
        currentQueueEntry = cycle[0];
        pendingQueue = cycle.slice(1);
        previousQueueEntries = [];
        playedQueueEntries = [currentQueueEntry];
      }
    }
    if (!currentQueueEntry) return;
    notifyQueue();
    prepareTrack(currentQueueEntry.track);
    loaded = false;
    wantsPlaying = false;
    audio.pause();
    setPlayButton(false);
    emitState(true);
  }

  function jumpTo(index) {
    if (playbackLocked || index < 0 || index >= pendingQueue.length) return;
    userIntent();
    if (currentQueueEntry) previousQueueEntries.push(currentQueueEntry);
    currentQueueEntry = pendingQueue.splice(index, 1)[0];
    rememberPlayed(currentQueueEntry);
    notifyQueue();
    startTrack(currentQueueEntry.track);
  }

  function addToQueue(track) {
    if (playbackLocked) return;
    pendingQueue.push({ id: ++queueEntryId, track: track, sourceIndex: null });
    notifyQueue();
  }

  function insertNext(track) {
    if (playbackLocked || !track) return;
    pendingQueue.unshift({ id: ++queueEntryId, track: track, sourceIndex: null });
    notifyQueue();
  }

  function removeFromQueue(index) {
    if (playbackLocked || index < 0 || index >= pendingQueue.length) return;
    var removedEntry = pendingQueue.splice(index, 1)[0];
    if (removedEntry.sourceIndex !== null) removedQueueEntries.push(removedEntry);
    notifyQueue();
  }

  function moveInQueue(from, to) {
    if (playbackLocked || from < 0 || from >= pendingQueue.length ||
        to < 0 || to >= pendingQueue.length || from === to) return;
    var moved = pendingQueue.splice(from, 1)[0];
    pendingQueue.splice(to, 0, moved);
    notifyQueue();
  }

  function setShuffle(enabled) {
    if (playbackLocked) return;
    var nextShuffle = Boolean(enabled);
    if (nextShuffle !== shuffle) {
      shuffle = nextShuffle;
      if (shuffle) {
        var playedIds = queueEntryIds(playedQueueEntries);
        previousQueueEntries = previousQueueEntries.filter(function (entry) { return playedIds[entry.id]; });
        pendingQueue = shuffleEntries(collectPendingFromOriginal());
      } else {
        pendingQueue = pendingInCollectionOrder();
        var played = queueEntryIds(playedQueueEntries);
        previousQueueEntries = previousQueueEntries.filter(function (entry) { return played[entry.id]; });
      }
      notifyQueue();
    }
    setShuffleButton(shuffle);
  }

  function setShuffleButton(enabled) {
    shuffleButton.classList[enabled ? 'add' : 'remove']('is-active');
    shuffleButton.setAttribute('aria-pressed', String(enabled));
    shuffleButton.setAttribute('aria-label', enabled ? 'Desactivar aleatorio' : 'Activar aleatorio');
    shuffleButton.setAttribute('title', enabled ? 'Desactivar aleatorio' : 'Activar aleatorio');
  }

  function cycleRepeat() {
    if (playbackLocked) return;
    repeat = repeat === 'off' ? 'all' : repeat === 'all' ? 'one' : 'off';
    if (!shuffle) {
      pendingQueue = pendingInCollectionOrder();
      notifyQueue();
    }
    paintRepeat();
  }

  function paintRepeat() {
    repeatOneMark.hidden = repeat !== 'one';
    repeatButton.classList[repeat !== 'off' ? 'add' : 'remove']('is-active');
    repeatButton.setAttribute('aria-pressed', String(repeat !== 'off'));
    repeatButton.setAttribute('aria-label', repeat === 'one' ? 'Repetir canción' :
      repeat === 'all' ? 'Repetir playlist' : 'Repetición desactivada');
    repeatButton.setAttribute('title', repeat === 'one' ? 'Repetir canción' :
      repeat === 'all' ? 'Repetir playlist' : 'Repetición desactivada');
  }

  function resume() {
    // Un invitado de Ritmo solo puede reanudar tras su propio temporizador.
    if ((playbackLocked && !sleepHold) || !currentTrack || !currentApi) return;
    userIntent();
    wantsPlaying = true;
    if (trackFinished) {
      // Tras acabar la última canción hay que empezar una escucha nueva, no reanudar la vieja.
      startTrack(currentTrack);
      return;
    }
    if (!loaded || audio.error) {
      // La calidad puede haber cambiado desde que la canción quedó preparada.
      if (!loaded) {
        sourceList = Quality.sources(currentTrack, canPlayType);
        sourceIndex = 0;
      }
      retryCount = 0;
      loadAudio(positionSeconds, true);
      return;
    }
    // Tras una pausa larga el servidor puede soltar la conexión y dejar play() sin
    // responder: se vuelve a pedir la canción desde el mismo punto.
    var token = loadToken;
    clearResumeWatchdog();
    resumeWatchdog = root.setTimeout(function () {
      resumeWatchdog = null;
      if (token === loadToken && wantsPlaying) loadAudio(positionSeconds, true);
    }, RESUME_TIMEOUT_MS);
    requestPlay(positionSeconds);
  }

  function pause() {
    wantsPlaying = false;
    if (retryTimer !== null) root.clearTimeout(retryTimer);
    retryTimer = null;
    clearResumeWatchdog();
    audio.pause();
    setPlayButton(false);
  }

  function toggle() {
    if (!currentTrack) return;
    if (loaded && !audio.paused) {
      if (!playbackLocked) pause();
    } else resume();
  }

  function seek(value) {
    var fraction = Math.max(0, Math.min(1000, Number(value) || 0)) / 1000;
    seekToPosition(getDuration() * fraction);
  }

  function seekToPosition(targetSeconds) {
    if (playbackLocked || !currentTrack) return;
    trackHadSeek = true;
    activePosition = null;
    targetSeconds = Math.max(0, Number(targetSeconds) || 0);
    var duration = getDuration();
    if (duration) targetSeconds = Math.min(targetSeconds, Math.max(0, duration - 1));
    if (loaded) seekMedia(targetSeconds);
    // El punto pedido vale desde ya. El audio puede tardar en llegar, y un corte, una pausa o
    // un cambio de calidad en ese hueco volvían al punto de antes.
    positionSeconds = targetSeconds;
    paintProgress(targetSeconds, duration);
    updateActiveLyric(targetSeconds);
    if (Media) Media.setPosition(targetSeconds, duration, true);
  }

  function setPlaybackLocked(locked) {
    playbackLocked = Boolean(locked);
    if (!playbackLocked) endSync();
    [
      playButton, fullPlayButton, previousButton, nextButton, shuffleButton, repeatButton,
      document.getElementById('full-previous'), document.getElementById('full-next'),
      seekBar, fullSeekBar
    ].forEach(function (control) {
      control.disabled = playbackLocked;
    });
    if (prepared) syncNext();
  }

  function setPlayingState(shouldPlay) {
    if (!currentTrack || sleepHold) return;
    wantsPlaying = Boolean(shouldPlay);
    if (loaded) {
      if (shouldPlay && audio.paused) requestPlay(positionSeconds);
      else if (!shouldPlay && !audio.paused) audio.pause();
    }
    setPlayButton(Boolean(shouldPlay));
  }

  // Seguimiento del anfitrión (Ritmo). En vez de saltar cada vez que hay diferencia, el invitado
  // acelera o frena un poco (como mucho un 8 %, sin cambiar el tono) hasta alcanzarlo, y solo
  // salta si la diferencia es grande. La posición del anfitrión se extrapola con el reloj local,
  // así se sigue corrigiendo entre una actualización de Listen y la siguiente.
  // La medición de la latencia tiene ruido (cientos de ms en datos móviles). Para no cambiar de
  // velocidad por cada vibración: zona muerta amplia, velocidades fijas, un tiempo mínimo entre
  // cambios y una referencia que filtra el ruido en vez de seguir cada muestra.
  var SYNC_START = 0.3;
  var SYNC_SETTLED = 0.08;
  var SYNC_RATE_SMALL = 0.04;
  var SYNC_RATE_BIG = 0.07;
  var SYNC_RATE_MIN_MS = 2000;
  var SYNC_SMOOTH = 0.5;
  var SYNC_ADOPT = 0.6;
  var lastRateChangeAt = 0;
  var SYNC_PAUSED_TOLERANCE = 0.3;

  // Un salto en una conversión reconecta el audio (AAC) y deja unos segundos sin sonido: ahí solo
  // se salta con mucha diferencia y se deja tiempo entre un salto y otro.
  function syncExpensive() {
    var source = currentSource();
    return Boolean(source && source.transcoded && !(typeof localKey !== 'undefined' && localKey));
  }
  // Cambiar la velocidad se oye como cortes en algunos equipos: solo se corrige con saltos.
  var SYNC_USE_RATE = false;
  function syncHard() { return syncExpensive() ? 3 : 1.5; }
  function syncCooldown() { return syncExpensive() ? 8000 : 3000; }
  var syncRef = null;
  var lastHardSeekAt = 0;

  function hostPosition() {
    return syncRef.position + (syncRef.playing ? (Date.now() - syncRef.at) / 1000 : 0);
  }

  function setSyncRate(rate) {
    if ((audio.playbackRate || 1) === rate) return;
    lastRateChangeAt = Date.now();
    try { audio.playbackRate = rate; } catch (error) { /* Sin cambio de velocidad en este navegador. */ }
  }

  // Nueva medida de la posición del anfitrión. Si solo difiere un poco de lo esperado es ruido de la
  // red: la referencia se acerca poco a poco. Si difiere mucho es un cambio real y se adopta entera.
  function updateSyncRef(position, playing) {
    if (syncRef && syncRef.playing && playing) {
      var gap = position - hostPosition();
      if (Math.abs(gap) <= SYNC_ADOPT) position = hostPosition() + gap * SYNC_SMOOTH;
    }
    syncRef = { position: position, at: Date.now(), playing: playing };
  }

  function endSync() {
    syncRef = null;
    setSyncRate(1);
  }

  function followHost() {
    if (!syncRef || !loaded || !currentTrack || retryTimer !== null) return;
    if (!syncRef.playing || audio.paused) {
      setSyncRate(1);
      return;
    }
    var drift = hostPosition() - currentPosition();
    var size = Math.abs(drift);
    if (size > syncHard()) {
      setSyncRate(1);
      if (Date.now() - lastHardSeekAt > syncCooldown() && true) {
        lastHardSeekAt = Date.now();
        trackHadSeek = true;
        seekMedia(clampToTrack(hostPosition()));
      }
      return;
    }
    if (!SYNC_USE_RATE) {
      setSyncRate(1);
      return;
    }
    var rate = audio.playbackRate || 1;
    var wanted = 1;
    if (rate === 1) {
      if (size >= SYNC_START) wanted = 1 + (drift > 0 ? 1 : -1) * (size > 1 ? SYNC_RATE_BIG : SYNC_RATE_SMALL);
    } else if (size > SYNC_SETTLED && (drift > 0) === (rate > 1)) {
      // Sigue corrigiendo hasta quedar casi igualado.
      wanted = 1 + (drift > 0 ? 1 : -1) * (size > 1 ? SYNC_RATE_BIG : SYNC_RATE_SMALL);
    }
    // Volver a la velocidad normal es inmediato; empezar o cambiar de ritmo espera un poco.
    if (wanted !== 1 && wanted !== rate && Date.now() - lastRateChangeAt < SYNC_RATE_MIN_MS) return;
    setSyncRate(wanted);
  }

  function clampToTrack(target) {
    var length = getDuration();
    return length ? Math.min(target, Math.max(0, length - 1)) : target;
  }

  function setSynchronizedQueue(tracks) {
    originalQueue = makeQueueEntries(tracks);
    pendingQueue = originalQueue.slice();
    currentQueueEntry = null;
    previousQueueEntries = [];
    playedQueueEntries = [];
    removedQueueEntries = [];
    notifyQueue();
  }

  function setSynchronizedPlayback(track, api, targetPositionSeconds, shouldPlay, upcomingTracks) {
    if (!track || !track.id) return;
    targetPositionSeconds = Math.max(0, Number(targetPositionSeconds) || 0);
    currentApi = api;
    var syncState = {
      positionSeconds: targetPositionSeconds,
      isPlaying: Boolean(shouldPlay),
      createdAt: Date.now()
    };
    var synchronizedQueue = [track].concat(upcomingTracks || []);
    function resetSynchronizedQueue() {
      originalQueue = makeQueueEntries(synchronizedQueue);
      currentQueueEntry = originalQueue[0];
      pendingQueue = originalQueue.slice(1);
      previousQueueEntries = [];
      playedQueueEntries = [currentQueueEntry];
      removedQueueEntries = [];
    }
    if (!currentTrack || currentTrack.id !== track.id) {
      resetSynchronizedQueue();
      notifyQueue();
      startTrack(track, syncState);
      return;
    }
    if (upcomingTracks) {
      resetSynchronizedQueue();
      notifyQueue();
    }
    updateSyncRef(targetPositionSeconds, Boolean(shouldPlay));
    var wasPlaying = loaded && !audio.paused;
    if (!shouldPlay) {
      setSyncRate(1);
      setPlayingState(false);
    }
    // Parado, o a punto de reanudar, el salto no se oye: se coloca en el punto exacto antes de sonar.
    if (loaded && (!shouldPlay || !wasPlaying) &&
        Math.abs(positionSeconds - targetPositionSeconds) > SYNC_PAUSED_TOLERANCE) {
      trackHadSeek = true;
      var target = clampToTrack(targetPositionSeconds);
      seekMedia(target);
      positionSeconds = target;
    }
    if (shouldPlay) setPlayingState(true);
    followHost();
  }

  function stop() {
    saveListenTime();
    playbackGeneration += 1;
    syncRef = null;
    setSyncRate(1);
    loadToken += 1;
    if (retryTimer !== null) root.clearTimeout(retryTimer);
    retryTimer = null;
    wantsPlaying = false;
    loaded = false;
    clearResumeWatchdog();
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    currentTrack = null;
    currentApi = null;
    synchronizedPlayback = null;
    recentTracks = [];
    if (audio.prefetch) audio.prefetch([]);
    sourceList = [];
    streamOffset = 0;
    scrobblePending = false;
    bar.hidden = true;
    setPlayButton(false);
    activeSeekBar = null;
    positionSeconds = 0;
    originalQueue = [];
    currentQueueEntry = null;
    pendingQueue = [];
    previousQueueEntries = [];
    playedQueueEntries = [];
    removedQueueEntries = [];
    queue = [];
    queueIndex = -1;
    updateTrackDisplay({});
    showSourceLabel();
    currentLyrics = null;
    lyricsStatus = 'empty';
    plainLyrics = '';
    lyricNodes = [];
    activeLyricIndex = -1;
    notifyPlayback();
    notifyLyrics();
    notifyQueue();
  }

  function snapshot() {
    refreshQueueState();
    function snapshotEntry(entry) {
      return entry ? { sourceIndex: entry.sourceIndex, track: entry.sourceIndex === null ? entry.track : null } : null;
    }
    return {
      queue: queue.slice(),
      index: queueIndex,
      position: positionSeconds,
      shuffle: shuffle,
      repeat: repeat,
      collection: originalQueue.map(function (entry) { return entry.track; }),
      currentEntry: snapshotEntry(currentQueueEntry),
      pendingEntries: pendingQueue.map(snapshotEntry),
      previousEntries: previousQueueEntries.map(snapshotEntry),
      playedEntries: playedQueueEntries.map(snapshotEntry),
      removedEntries: removedQueueEntries.map(snapshotEntry),
      listen: { eventId: listenEventId, seconds: listenedSeconds, startedAt: trackStartedAt,
        scrobbled: scrobbled, active: activeSeconds, saved: savedSeconds, seeked: trackHadSeek }
    };
  }

  // Recupera la cola guardada; la colección viva vuelve a quedar separada de las pendientes.
  function restore(saved, api) {
    if (!saved || !api || currentTrack || playbackLocked || !saved.queue || !saved.queue.length) return false;
    var savedQueue = saved.queue.slice();
    var savedIndex = Math.max(0, Math.min(Math.floor(Number(saved.index) || 0), savedQueue.length - 1));
    var position = Math.max(0, Number(saved.position) || 0);
    var length = Number(savedQueue[savedIndex].duration) || 0;
    if (length && position > length - 2) position = 0;
    var listen = saved.listen || {};
    var sourceTracks = Array.isArray(saved.collection) ? saved.collection : savedQueue;
    if (!Array.isArray(saved.collection) && Array.isArray(saved.base)) {
      sourceTracks = saved.base.map(function (index) { return savedQueue[index]; }).filter(Boolean);
    }
    originalQueue = makeQueueEntries(sourceTracks);
    var usedEntries = Object.create(null);
    function restoredEntry(track) {
      for (var index = 0; index < originalQueue.length; index += 1) {
        var entry = originalQueue[index];
        if (usedEntries[entry.id] || entry.track !== track) continue;
        usedEntries[entry.id] = true;
        return entry;
      }
      return { id: ++queueEntryId, track: track, sourceIndex: null };
    }
    function restoredStateEntry(value) {
      if (!value) return null;
      var sourceIndex = Number(value.sourceIndex);
      if (value.sourceIndex !== null && isFinite(sourceIndex) && sourceIndex >= 0 &&
          sourceIndex < originalQueue.length) return originalQueue[sourceIndex];
      return { id: ++queueEntryId, track: value.track, sourceIndex: null };
    }
    if (Array.isArray(saved.collection) && saved.currentEntry) {
      currentQueueEntry = restoredStateEntry(saved.currentEntry);
      pendingQueue = (saved.pendingEntries || []).map(restoredStateEntry).filter(Boolean);
      previousQueueEntries = (saved.previousEntries || []).map(restoredStateEntry).filter(Boolean);
      playedQueueEntries = (saved.playedEntries || []).map(restoredStateEntry).filter(Boolean);
      removedQueueEntries = (saved.removedEntries || []).map(restoredStateEntry).filter(Boolean);
      if (!playedQueueEntries.length && currentQueueEntry) playedQueueEntries = [currentQueueEntry];
    } else {
      previousQueueEntries = savedQueue.slice(0, savedIndex).map(restoredEntry);
      currentQueueEntry = restoredEntry(savedQueue[savedIndex]);
      pendingQueue = savedQueue.slice(savedIndex + 1).map(restoredEntry);
      playedQueueEntries = previousQueueEntries.concat([currentQueueEntry]);
      removedQueueEntries = [];
    }
    currentApi = api;
    shuffle = Boolean(saved.shuffle);
    setShuffleButton(shuffle);
    repeat = saved.repeat === 'all' || saved.repeat === 'one' ? saved.repeat : 'off';
    paintRepeat();
    prepareTrack(currentQueueEntry.track);
    loaded = false;
    positionSeconds = position;
    if (listen.eventId) {
      listenEventId = listen.eventId;
      listenedSeconds = Number(listen.seconds) || 0;
      scrobbled = Boolean(listen.scrobbled);
      activeSeconds = Number(listen.active) || 0;
      // Una sesión antigua ya enviada conserva su registro original.
      savedSeconds = listen.sent ? 86400 : Number(listen.saved) || 0;
      activePosition = position;
      activeAt = Date.now();
      trackHadSeek = Boolean(listen.seeked);
      trackStartedAt = Number(listen.startedAt) || 0;
      clockStarted = trackStartedAt > 0;
    }
    paintProgress(positionSeconds, trackDuration());
    showSourceLabel();
    setPlayButton(false);
    setMessage('');
    notifyQueue();
    return true;
  }

  function unlock() {
    if (loaded || audio.isNative) return;
    audio.src = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';
    var started = audio.play();
    if (started && started.catch) started.catch(function () {});
  }

  audio.addEventListener('loadedmetadata', function () {
    if (!loaded || !pendingSeek) return;
    audio.currentTime = pendingSeek;
    pendingSeek = 0;
  });
  audio.addEventListener('timeupdate', function () {
    if (!loaded) return;
    if (sleepTimer) sleepTimer.check();
    if (reloading) {
      if (pendingSeek || audio.paused) return;
      reloading = false;
    }
    var position = currentPosition();
    var duration = getDuration();
    updateProgress(position, duration);
    followHost();
    // El límite de reanudaciones es por cortes seguidos, no por canción.
    if (resumeAttempts && position - resumedFrom > 30) resumeAttempts = 0;
    if (Media) Media.setPosition(position, duration);
    emitState();
    if (audio.paused || !duration) return;
    // Cuando la actual ya suena con soltura se van bajando las siguientes.
    if (position - streamOffset > 5 && Date.now() - preloadAt > 3000) syncPreload();
    if (duration - position < 30) prepareNext();
  });
  audio.addEventListener('ended', function () {
    if (!loaded) return;
    var source = currentSource();
    // Una transcodificación cortada por la red «termina» antes de tiempo.
    if (source && source.transcoded && trackDuration() && currentPosition() < trackDuration() - 5 &&
        resumeAttempts < 3) {
      resumeAttempts += 1;
      resumedFrom = positionSeconds;
      if (sleepTimer) sleepTimer.check();
      loadAudio(positionSeconds, wantsPlaying);
      return;
    }
    positionSeconds = currentPosition();
    completeTrack();
  });
  audio.addEventListener('error', handleAudioError);
  audio.addEventListener('playing', function () {
    if (!loaded) return;
    retryCount = 0;
    if (sleepTimer && sleepTimer.check()) return;
    setPlayButton(true);
    if (Media) {
      Media.apply();
      Media.setPlaying(true);
      Media.setPosition(currentPosition(), getDuration(), true);
    }
  });
  // Llamadas, alarmas o quitarse los auriculares pausan sin pasar por la interfaz.
  if (root.addEventListener) root.addEventListener('pagehide', saveListenTime);
  audio.addEventListener('pause', function () {
    saveListenTime();
    if (!loaded || audio.ended) return;
    if (audio.interrupted) {
      wantsPlaying = false;
      clearResumeWatchdog();
    }
    setPlayButton(false);
    if (Media) Media.setPlaying(false);
    emitState(true);
  });
  audio.addEventListener('waiting', function () {
    if (!loaded || reloading || audio.seeking || currentPosition() - streamOffset < 3) return;
    if (audio.holdPrefetch) audio.holdPrefetch(15000);
    if (Quality.reportStall()) {
      setMessage('Conexión inestable: se cambia a AAC');
      applyQuality();
    }
  });

  if (root.addEventListener) {
    root.addEventListener('online', function () { if (retryTimer !== null) retryNow(); });
    root.addEventListener('pagehide', function () { emitState(true); });
  }
  if (document.addEventListener) {
    document.addEventListener('visibilitychange', function () {
      if (sleepTimer) sleepTimer.check();
      // En segundo plano el reintento puede haber quedado congelado.
      if (!document.hidden && retryTimer !== null) retryNow();
      emitState(true);
    });
  }

  // «Al terminar esta canción» y un cambio de red alteran lo que debe sonar después.
  if (sleepTimer) {
    var stopAtEnd = false;
    sleepTimer.subscribe(function (state) {
      if (state.endOfTrack === stopAtEnd) return;
      stopAtEnd = state.endOfTrack;
      if (prepared) syncNext();
    });
  }
  if (Quality.subscribe) Quality.subscribe(function () { if (prepared) syncNext(); });

  if (Media) {
    Media.setHandlers({
      play: resume,
      pause: function () { if (!playbackLocked) pause(); },
      previous: previous,
      next: function () { next(true); },
      seek: seekToPosition
    });
  }

  playButton.addEventListener('click', toggle);
  fullPlayButton.addEventListener('click', toggle);
  document.getElementById('full-previous').addEventListener('click', previous);
  nextButton.addEventListener('click', function () { next(true); });
  document.getElementById('full-next').addEventListener('click', function () { next(true); });
  shuffleButton.addEventListener('click', function () { setShuffle(!shuffle); });
  repeatButton.addEventListener('click', cycleRepeat);
  bindSeekBar(seekBar);
  bindSeekBar(fullSeekBar);
  [artist, fullArtist].forEach(function (button) {
    button.addEventListener('click', function () {
      if (contextHandler && currentTrack && currentTrack.artistId) {
        contextHandler('artist', currentTrack.artistId, currentTrack.artist);
      }
    });
  });
  [album, fullAlbum].forEach(function (button) {
    button.addEventListener('click', function () {
      if (contextHandler && currentTrack && currentTrack.albumId) {
        contextHandler('album', currentTrack.albumId, currentTrack.album);
      }
    });
  });

  // Una revisión evita editar otra entrada si la cola cambió entre dos pulsaciones.
  function queuePreview(offset) {
    return pendingQueue.slice(offset, offset + 25).map(function (entry) {
      return {
        cover: String(entry.track.coverArt || entry.track.albumId || '').slice(0, 256),
        title: Array.from(String(entry.track.title || 'Sin título')).slice(0, 180).join(''),
        artist: Array.from(String(entry.track.artist || '')).slice(0, 120).join('')
      };
    });
  }

  function editQueue(edit, client) {
    if (playbackLocked || !client) return false;
    if (edit.kind === 'append' || edit.kind === 'prepend') {
      if (!edit.track || typeof edit.track.id !== 'string' || !edit.track.id) return false;
      if (!currentTrack) currentApi = client;
      if (edit.kind === 'append') addToQueue(publicTrack(edit.track));
      else insertNext(publicTrack(edit.track));
      return true;
    }
    var index = edit.index;
    if (edit.revision !== queueRevision || !Number.isInteger(index) || index < 0 || index >= pendingQueue.length) return false;
    if (edit.kind === 'remove') removeFromQueue(index);
    else if (edit.kind === 'jump') {
      if (!currentTrack) currentApi = client;
      jumpTo(index);
    } else if (edit.kind === 'move' && Number.isInteger(edit.to) && edit.to >= 0 && edit.to < pendingQueue.length) {
      moveInQueue(index, edit.to);
    } else return false;
    return true;
  }

  var connectRoute = null;
  var lastConnectLevel = 1;

  function publicTrack(source) {
    var track = {};
    ['id', 'title', 'artist', 'artistId', 'album', 'albumId', 'coverArt', 'duration',
      'suffix', 'contentType', 'bitRate', 'year', 'genre', 'track', 'version'].forEach(function (field) {
      var value = source[field];
      if (typeof value === 'string' || typeof value === 'number') track[field] = value;
    });
    var artist = source.artists && source.artists[0];
    if (artist && typeof artist.name === 'string') track.artists = [{ name: artist.name }];
    return track;
  }

  // Índices compartidos para conservar duplicados, historial y orden al desactivar el aleatorio.
  function connectSnapshot() {
    if (!currentTrack || playbackLocked || !currentQueueEntry) return null;
    var entries = originalQueue.slice();
    var ids = new Map();
    entries.forEach(function (entry, i) { ids.set(entry.id, i); });
    function index(entry) {
      if (!ids.has(entry.id)) {
        ids.set(entry.id, entries.length);
        entries.push(entry);
      }
      return ids.get(entry.id);
    }
    var state = {
      original: originalQueue.length, current: index(currentQueueEntry),
      pending: pendingQueue.map(index), previous: previousQueueEntries.map(index),
      played: playedQueueEntries.map(index), removed: removedQueueEntries.map(index),
      shuffle: shuffle, repeat: repeat, event: listenEventId, active: activeSeconds,
      saved: savedSeconds, listened: listenedSeconds, scrobbled: scrobbled, started: trackStartedAt
    };
    state.tracks = entries.map(function (entry) { return publicTrack(entry.track); });
    return state;
  }

  function connectStart(state, api, position, waitForSource) {
    if (playbackLocked || !api || !state || !Array.isArray(state.tracks) || !state.event ||
        !Number.isInteger(state.original) || state.original < 0 || state.original > state.tracks.length ||
        state.tracks.some(function (track) { return !track || typeof track.id !== 'string' || !track.id; })) return false;
    var entries = makeQueueEntries(state.tracks);
    entries.slice(state.original).forEach(function (entry) { entry.sourceIndex = null; });
    function entryAt(i) {
      if (!Number.isInteger(i) || !entries[i]) throw new Error('Cola incompleta');
      return entries[i];
    }
    var current = entryAt(state.current);
    var lists = [state.pending, state.previous, state.played, state.removed].map(function (list) {
      return list.map(entryAt);
    });
    currentApi = api;
    currentQueueEntry = current;
    originalQueue = entries.slice(0, state.original);
    pendingQueue = lists[0];
    previousQueueEntries = lists[1];
    playedQueueEntries = lists[2];
    removedQueueEntries = lists[3];
    shuffle = Boolean(state.shuffle);
    repeat = state.repeat === 'all' || state.repeat === 'one' ? state.repeat : 'off';
    setShuffleButton(shuffle);
    paintRepeat();
    notifyQueue();
    var sync = { positionSeconds: position, isPlaying: true, createdAt: Date.now(), connect: state, waitForSource: waitForSource };
    userIntent();
    startTrack(current.track, sync);
    syncRef = null;
    return true;
  }

  root.SonarisKVPlayer = {
    // Hasta recibir el último estado del origen, solo él envía el scrobble.
    connectFinish: function (event, source) {
      if (!connectWaiting || event !== listenEventId) return;
      connectWaiting = false;
      if (!source || source.event !== event || !currentTrack) return;
      activeSeconds = Math.max(activeSeconds, source.active);
      listenedSeconds = Math.max(listenedSeconds, source.listened);
      scrobbled = scrobbled || source.scrobbled;
      if (trackStartedAt) maybeScrobble(positionSeconds, getDuration(), false);
    },
    connectSnapshot: connectSnapshot,
    connectProgress: function () {
      return { active: activeSeconds, listened: listenedSeconds, scrobbled: scrobbled, pending: scrobblePending, audible: connectPlaying };
    },
    connectStart: connectStart,
    connectEvent: function () { return currentTrack ? listenEventId : null; },
    changeOutput: changeOutput,
    connectVolume: function () { return Math.round(audio.volume * 100); },
    connectLevel: function (value) {
      if (audio.volume > 0) lastConnectLevel = audio.volume;
      audio.volume = Math.min(100, Math.max(0, value)) / 100;
    },
    connectMute: function (mute) {
      if (mute && audio.volume > 0) lastConnectLevel = audio.volume;
      audio.volume = mute ? 0 : lastConnectLevel;
    },
    connectModes: function () { return { shuffle: shuffle, repeat: repeat, muted: Boolean(audio.muted) }; },
    setConnectRoute: function (handler) { connectRoute = handler; },
    connectTrack: publicTrack,
    queueState: function () { return { revision: queueRevision, count: pendingQueue.length }; },
    queuePreview: queuePreview,
    editQueue: editQueue,
    playHere: function (tracks, client, index, random) {
      if (random) playShuffledQueue(tracks, client, index);
      else playQueue(tracks, client, index);
    },
    play: function (track, client, compatibility) {
      if (!connectRoute || !connectRoute([track], 0, false)) play(track, client, compatibility);
    },
    playQueue: function (tracks, client, index, random) {
      if (!connectRoute || !connectRoute(tracks, index, random)) playQueue(tracks, client, index, random);
    },
    playShuffledQueue: function (tracks, client, index) {
      if (!connectRoute || !connectRoute(tracks, index, true)) playShuffledQueue(tracks, client, index);
    },
    addToQueue: addToQueue,
    insertNext: insertNext,
    removeFromQueue: removeFromQueue,
    moveInQueue: moveInQueue,
    setShuffle: setShuffle,
    cycleRepeat: cycleRepeat,
    setQueueListener: function (listener) { queueListener = listener; notifyQueue(); },
    // Avisa al pausar o reanudar, para que la lista muestre si la canción marcada suena o está en pausa.
    setPlayStateListener: function (listener) { playStateListener = listener; },
    setPlaybackListener: function (listener) { playbackListener = listener; notifyPlayback(); },
    setLyricsListener: function (listener) { lyricsListener = listener; notifyLyrics(); },
    getLyricsState: function () {
      return {
        track: currentTrack,
        lines: currentLyrics ? currentLyrics.lines : [],
        activeIndex: activeLyricIndex,
        plainLyrics: plainLyrics,
        status: lyricsStatus
      };
    },
    setContextHandler: function (handler) { contextHandler = handler; },
    getQueue: function () { return { tracks: queue.slice(), index: queueIndex }; },
    getPlaybackState: function () {
      var isPlaying = loaded && !audio.paused && !audio.ended;
      return {
        isPlaying: isPlaying,
        positionSeconds: positionSeconds,
        durationSeconds: getDuration()
      };
    },
    setPlaybackLocked: setPlaybackLocked,
    sleepTimer: sleepTimer,
    applyQuality: applyQuality,
    qualityPending: qualityPending,
    refreshSources: refreshSources,
    scrollToLyric: scrollToLyric,
    restore: restore,
    jumpTo: jumpTo,
    unlock: unlock,
    pause: pause,
    resume: resume,
    setStateListener: function (listener) { stateListener = listener; },
    getSourceLabel: function () { return currentSource() ? currentSource().label : ''; },
    setSynchronizedQueue: setSynchronizedQueue,
    setSynchronizedPlayback: setSynchronizedPlayback,
    isPlaybackLocked: function () { return playbackLocked; },
    getCurrentTrack: function () { return currentTrack; },
    next: function () { next(true); },
    previous: previous,
    toggle: toggle,
    seek: seek,
    seekToPosition: seekToPosition,
    stop: stop
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
