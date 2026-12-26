import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { connectMpv } from './mpv.js';
import { getProgress, saveProgress, completeEpisode, pathname } from './progress.js';
import { getLiveDomain } from './http.js';
import { createStatus } from './playback-status.js';
import { streamAbyss } from './abyss-progressive.js';

export const PROGRESSIVE_MEDIA_LOAD_TIMEOUT_MS = 120000;

const validTime = value => Number.isFinite(value) && value >= 0;
const stopped = () => Object.assign(new Error('Playback stopped'), { code: 'PLAYBACK_STOPPED' });

function launch(player, args, stdout = 'ignore') {
  const child = spawn(player, args, { detached: true, stdio: ['pipe', stdout, 'ignore'] });
  let done = false;
  const exit = new Promise(resolve => {
    child.once('error', error => resolve({ error }));
    child.once('close', (code, signal) => { done = true; resolve({ code, signal }); });
  });
  const kill = signal => {
    try { if (child.pid) process.kill(-child.pid, signal); }
    catch (error) { if (error.code !== 'ESRCH') throw error; }
  };
  return { child, exit, async close() {
    if (!done) {
      kill('SIGTERM');
      const timer = setTimeout(() => kill('SIGKILL'), 2000);
      await exit;
      clearTimeout(timer);
    }
    kill('SIGKILL');
    child.stdin.destroy();
  } };
}

// Keep the DU iframe in its own process and read playback status over stdout.
export async function playDu({ animeUrl, episodeUrl, label, playerArgs = [] }) {
  const episode = pathname(episodeUrl);
  if (!/^\/.*-\d+\.html$/.test(episode)) throw new Error('DU: invalid episode URL');
  const url = new URL(episode, await getLiveDomain());
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('DU: invalid site');
  const previous = await getProgress(animeUrl, episodeUrl);
  const target = previous?.state === 'unfinished' ? previous.positionSeconds : 0;
  const script = fileURLToPath(new URL('./du-player.py', import.meta.url));
  const args = ['-I', '-u', script, url.href, label, String(target)];
  if (playerArgs.includes('--ao=null') || playerArgs.includes('--mute=yes')) args.push('--mute');
  const player = launch('python3', args, 'pipe');
  const status = createStatus();
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  let last, ended = false, stopping, savedAt = Date.now();
  const stop = () => { stopping ??= player.close(); };
  for (const signal of signals) process.on(signal, stop);
  try {
    status.update({ label, phase: 'preparing', target });
    for await (const line of createInterface({ input: player.child.stdout })) {
      const { position, duration, paused, buffering, ahead, eof } = JSON.parse(line);
      if (!validTime(position) || !validTime(duration) || duration <= 0 || position > duration + 1) {
        throw new Error('DU: invalid playback position');
      }
      last = { positionSeconds: position, durationSeconds: duration };
      ended = eof === true;
      if (ended) break;
      status.update({ label, phase: paused ? 'paused' : buffering ? 'buffering' : 'playing', position, duration, ahead });
      if (Date.now() - savedAt >= 5000) {
        await saveProgress(animeUrl, episodeUrl, last);
        savedAt = Date.now();
      }
    }
    const { code, error } = await player.exit;
    if (!stopping && code === 0 && ended && last.positionSeconds >= last.durationSeconds - 2) {
      await completeEpisode(animeUrl, episodeUrl);
      return { outcome: 'finished' };
    }
    if (last) await saveProgress(animeUrl, episodeUrl, last);
    if (!stopping && ended) throw new Error('DU: video ended unexpectedly');
    if (error?.code === 'ENOENT' || code === 3) throw new Error('DU: install Python 3, PySide6 and Qt WebEngine 6.8+ (Arch: pyside6 qt6-webengine)');
    if (code === 4) throw new Error('DU: the site requires verification');
    if (code === 5) throw new Error('DU: the embedded video could not play');
    if (code === 6) throw new Error('DU: expected an HTTP or SOCKS5 proxy');
    if (!last || (!stopping && code !== 0)) throw new Error('DU: player closed before playback or failed');
    return { outcome: 'stopped' };
  } finally {
    status.close();
    await (stopping ?? player.close());
    for (const signal of signals) process.off(signal, stop);
  }
}

// All asynchronous session work races a single terminal event. This also allows
// cancellation while loadfile/seek is waiting for a reply or cache growth.
export async function playEpisode({ streamUrl, animeUrl, episodeUrl, label,
  player = 'mpv', playerArgs = [], progressivePlayerArgs = [], jar,
  quality = 'h', progressive = true, loadTimeoutMs }) {
  let directory, playerProcess, client, connecting, source, saveTimer;
  let sourceResult, sourceError, terminal, loaded = false, playing = false;
  let starting = false, observedPlayback = false;
  let position, duration, ahead, buffering = false, ranges = [], saveQueue = Promise.resolve();
  const status = createStatus();
  const abort = new AbortController();
  let end;
  const ended = new Promise(resolve => { end = resolve; });
  const finish = event => { if (!terminal) { terminal = event; end(event); } };
  const onSignal = () => finish({ reason: 'stop' });
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  for (const signal of signals) process.on(signal, onSignal);
  const guard = promise => Promise.race([promise, ended.then(event => { throw event.error || stopped(); })]);
  const poll = async () => {
    await delay(40);
    if (terminal) throw terminal.error || stopped();
  };
  const waitFor = async (predicate, timeout, message) => {
    const start = Date.now();
    while (!predicate()) {
      if (Date.now() - start > timeout) throw new Error(message);
      await poll();
    }
  };
  const save = () => {
    if (!playing || !observedPlayback || !validTime(position)) return saveQueue;
    const snapshot = { positionSeconds: position, durationSeconds: duration };
    saveQueue = saveQueue.then(() => saveProgress(animeUrl, episodeUrl, snapshot));
    return saveQueue;
  };
  const startSource = output => {
    source = streamAbyss({ jar, id: abyssId, quality, output, signal: abort.signal,
      allowQualityFallback: progressive, ...(progressive ? {} : { maxRetries: 0 }) })
      .then(result => { sourceResult = result; if (!output.destroyed) output.end(); return result; })
      .catch(error => { sourceError = error; finish({ reason: 'error', error }); output.destroy(); });
    return source;
  };
  const abyssId = /^https?:\/\/(?:[\w-]+\.)*abyssplayer\.com\/([\w-]+)(?:[/?#]|$)/i.exec(streamUrl)?.[1];
  const isAbyss = Boolean(abyssId && jar);
  let result;
  try {
    const previous = await getProgress(animeUrl, episodeUrl);
    let target = previous?.state === 'unfinished' ? previous.positionSeconds : 0;
    duration = previous?.state === 'unfinished' ? previous.durationSeconds : undefined;
    directory = await mkdtemp(path.join(os.tmpdir(), 'anime-playback-'));
    const socket = path.join(directory, 'mpv.sock');
    let media = streamUrl;
    if (isAbyss && !progressive) {
      status.update({ label, phase: 'downloading' });
      media = path.join(directory, 'episode.mp4');
      const output = createWriteStream(media);
      const flushed = new Promise((resolve, reject) => { output.once('finish', resolve); output.once('error', reject); });
      // Observe rejection immediately while the source is still running.
      flushed.catch(() => {});
      await guard(startSource(output));
      if (sourceResult?.completed !== true) throw sourceError || new Error('Incomplete Abyss source');
      await guard(flushed);
    }
    const streaming = isAbyss && progressive;
    // Measure the startup buffer in playable seconds so it works across bitrates.
    const args = [
      ...(streaming ? ['--cache-pause=yes', '--cache-pause-initial=yes', '--cache-pause-wait=5', '--cache-secs=180'] : []),
      ...playerArgs, ...(streaming ? progressivePlayerArgs : []),
      // keep-open suppresses end-file at EOF, preventing completion/auto-next.
      '--keep-open=no', '--idle=yes', '--pause=yes', `--input-ipc-server=${socket}`,
      ...(streaming ? ['--cache=yes', '--cache-on-disk=yes', `--demuxer-cache-dir=${directory}`,
        ...(target > 0 ? [`--demuxer-readahead-secs=${target + 5}`] : []),
        '--demuxer-max-bytes=2GiB', '--demuxer-max-back-bytes=64MiB'] : [])];
    playerProcess = launch(player, args);
    playerProcess.child.stdin.on('error', error => {
      if (error.code !== 'EPIPE' && error.code !== 'ERR_STREAM_DESTROYED') finish({ reason: 'error', error });
    });
    playerProcess.exit.then(({ code, signal, error }) => finish(error || code || signal || !client ?
      { reason: 'error', error: error || new Error(signal ? `Player terminated by ${signal}` : !client ? 'Player exited before IPC tracking was established' : `Player exited with status ${code}`) } : { reason: 'quit' }));
    connecting = connectMpv(socket, { signal: abort.signal });
    client = await guard(connecting);
    client.on('disconnect', error => {
      // A normal window close tears down IPC just before the process exits.
      // Give the exit event a short opportunity to distinguish quit from a
      // broken IPC connection on a still-running player.
      Promise.race([playerProcess.exit, delay(100).then(() => ({ error }))])
        .then(({ code, signal, error: exitError }) => finish(exitError || code || signal ?
          { reason: 'error', error: exitError || (signal ? new Error(`Player terminated by ${signal}`) : error) } : { reason: 'quit' }));
    });
    client.on('file-loaded', () => { loaded = true; });
    client.on('end-file', event => {
      if (event.reason === 'error') {
        finish({ reason: 'error', error: new Error(`mpv playback failed: ${event.file_error || 'cannot play media'}`) });
      } else finish(event);
    });
    const updateStatus = () => status.update({
      label, phase: !playing ? 'preparing' : buffering ? 'buffering' : 'playing',
      position, duration, target, ahead,
      buffered: ranges.find(range => range.start <= 1 && range.end >= 0)?.end,
    });
    client.on('property-change', event => {
      if (event.name === 'time-pos' && validTime(event.data)) {
        position = event.data;
        if ((playing || starting) && position > 0) observedPlayback = true;
      }
      if (event.name === 'duration' && validTime(event.data) && event.data > 0) duration = event.data;
      if (event.name === 'demuxer-cache-state') ranges = event.data?.['seekable-ranges'] || [];
      if (event.name === 'paused-for-cache') buffering = event.data === true;
      if (event.name === 'demuxer-cache-duration') ahead = event.data;
      updateStatus();
    });
    for (const [id, property] of ['time-pos', 'duration', 'demuxer-cache-state', 'paused-for-cache', 'demuxer-cache-duration'].entries()) {
      await guard(client.command(['observe_property', id + 1, property]));
    }
    const loading = client.command(['loadfile', streaming ? '-' : media]);
    if (streaming) startSource(playerProcess.child.stdin);
    await guard(loading);
    // Progressive playback may spend time switching qualities before the
    // first playable bytes arrive. Keep a shorter budget for local/full files.
    await waitFor(() => loaded, loadTimeoutMs ?? (streaming ? PROGRESSIVE_MEDIA_LOAD_TIMEOUT_MS : 30000), 'mpv did not load media');
    // End timestamps may exceed duration by a fraction of a frame. Replay the
    // final second instead of waiting for an unreachable cache position; only
    // actual EOF below can mark completion and trigger auto-next.
    if (validTime(duration) && duration > 0) target = Math.min(target, Math.max(0, duration - 1));
    if (target > 0) {
      if (streaming) {
        let highWater = -1, lastGrowth = Date.now();
        while (!ranges.some(range => validTime(range.start) && validTime(range.end) && range.start <= target && range.end >= target)) {
          const buffered = Math.max(-1, ...ranges.map(range => validTime(range.end) ? range.end : -1));
          if (buffered > highWater) { highWater = buffered; lastGrowth = Date.now(); }
          if (Date.now() - lastGrowth > 60000) throw new Error('Resume target unreachable: cache stopped growing for 60 seconds; try download-first playback');
          await poll();
        }
      }
      await guard(client.command(['seek', target, 'absolute+exact']));
      const seekDeadline = Date.now() + 5000;
      while (true) {
        const actual = await guard(client.command(['get_property', 'time-pos']));
        if (validTime(actual) && Math.abs(actual - target) <= 2) { position = actual; break; }
        if (Date.now() >= seekDeadline) throw new Error('Resume seek could not be confirmed; saved progress preserved');
        await poll();
      }
    }
    starting = true;
    await guard(client.command(['set_property', 'pause', false]));
    playing = true;
    starting = false;
    updateStatus();
    saveTimer = setInterval(() => { save().catch(error => finish({ reason: 'error', error })); }, 5000);
    const event = await ended;
    if (event.error) throw event.error;
    if (event.reason === 'eof') {
      if (source && !sourceResult) { abort.abort(); await source; }
      if (isAbyss && sourceResult?.completed !== true) throw sourceError || new Error('Incomplete Abyss source at EOF');
      if (duration && (!validTime(position) || position < duration - 2)) throw new Error('Unexpected early EOF');
      clearInterval(saveTimer);
      await saveQueue;
      await completeEpisode(animeUrl, episodeUrl);
      result = { outcome: 'finished' };
    } else result = { outcome: 'stopped' };
  } catch (error) {
    result = error.code === 'PLAYBACK_STOPPED' ? { outcome: 'stopped' } : { outcome: 'failed', error };
  } finally {
    clearInterval(saveTimer);
    if (result?.outcome !== 'finished') {
      try { await save(); } catch (error) { result = { outcome: 'failed', error }; }
    }
    abort.abort();
    await connecting?.then(connection => connection.close(), () => {});
    await playerProcess?.close();
    await source;
    status.close();
    if (directory) await rm(directory, { recursive: true, force: true });
    for (const signal of signals) process.off(signal, onSignal);
  }
  return result;
}
