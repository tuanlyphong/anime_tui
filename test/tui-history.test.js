import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const tui = path.join(root, "tui_anime.sh");
const cli = path.join(root, "anime.js");

async function run(command, args, options = {}) {
  const child = spawn(command, args, {
    cwd: root,
    env: { ...process.env, ...options.env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const stdout = [];
  const stderr = [];
  child.stdout.on("data", (chunk) => stdout.push(chunk));
  child.stderr.on("data", (chunk) => stderr.push(chunk));
  return await new Promise((resolve) =>
    child.once("close", (code) => resolve({
      code,
      stdout: Buffer.concat(stdout).toString(),
      stderr: Buffer.concat(stderr).toString(),
    })),
  );
}

async function setup(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "anime-tui-history-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test("CLI failures print a concise actionable error without a stack trace", async () => {
  const result = await run(process.execPath, [cli, "streams", "invalid"]);
  assert.equal(result.code, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "episodeId not found\n");
});

test("V15 successful exit retains highest watched progress", async (t) => {
  const home = await setup(t);
  const env = { HOME: home };
  for (const episode of ["Tập 07", "Tập 03"]) {
    const result = await run(process.execPath, [cli, "history-add", "Title", "/anime", "poster", episode], { env });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, "");
  }
  const history = JSON.parse(
    await readFile(path.join(home, ".local", "share", "anime-tui", "history.json"), "utf8"),
  );
  assert.equal(history[0].latestEpisode, "Tập 07");
});

test("a rotated domain keeps the highest episode and manual completion on one history row", async t => {
  const home = await setup(t);
  const command = (...args) => run(process.execPath, [cli, ...args], { env: { HOME: home } });
  await command('history-add', 'Title', 'https://old.test/series/', 'poster', 'Tập 24');
  await command('history-complete', 'https://new.test/series');
  const replay = await command('history-add', 'Title', 'https://new.test/series', 'poster', 'Tập 03', '--print-latest');
  assert.equal(replay.stdout, 'Tập 24\n');
  assert.equal((await command('history')).stdout, '');
  assert.equal((await command('history', 'completed')).stdout, 'Title [Tập 24]\thttps://new.test/series\tposter\n');
});

test("history updates keep the user's symlink, including when its target is missing", async t => {
  const home = await setup(t);
  const dir = path.join(home, '.local/share/anime-tui');
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, 'history.json');
  const target = path.join(home, 'managed.json');
  await symlink(target, file);
  const add = () => run(process.execPath, [cli, 'history-add', 'New', '/anime', '', 'Tập 24'], { env: { HOME: home } });
  assert.equal((await add()).code, 1);
  assert.equal(await readlink(file), target);
  await writeFile(target, '[]');
  assert.equal((await add()).code, 0);
  assert.equal(await readlink(file), target);
  assert.equal(JSON.parse(await readFile(target, 'utf8'))[0].latestEpisode, 'Tập 24');
});

test("a broken history file is reported and never overwritten by history-add", async t => {
  const home = await setup(t);
  const dir = path.join(home, '.local/share/anime-tui');
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, 'history.json');
  for (const broken of ['[{', '{}', '[{"title":null}]']) {
    await writeFile(file, broken);
    const result = await run(process.execPath, [cli, 'history-add', 'New', '/anime', 'poster', 'Tập 24'], { env: { HOME: home } });
    assert.equal(result.code, 1);
    assert.match(result.stderr, /history\.json/);
    assert.equal(await readFile(file, 'utf8'), broken);
  }
});

test("V16 failed player does not record history", async (t) => {
  const directory = await setup(t);
  const log = path.join(directory, "calls");
  const script = `
    export ANIME_TUI_TESTING=1 HOME=${JSON.stringify(directory)}
    source ${JSON.stringify(tui)}
    _play() { printf 'play\\n' >>${JSON.stringify(log)}; return 1; }
    _play_and_record stream Title /anime poster 'Tập 02'
  `;
  const result = await run("/bin/bash", ["-c", script]);

  assert.equal(result.code, 1, result.stderr);
  assert.equal(await readFile(log, "utf8"), "play\n");
});

test("V17 V19 successful exit refreshes one canonical header suffix", async (t) => {
  const directory = await setup(t);
  const fakeCli = path.join(directory, "fake-cli");
  await writeFile(fakeCli, `#!/bin/bash
case "$1" in
  history-add) exit 0 ;;
  history) printf 'Title [Tập 07]\\t/anime\\tposter\\n' ;;
  completed) exit 0 ;;
esac
`);
  await chmod(fakeCli, 0o755);
  const script = `
    export ANIME_TUI_TESTING=1 HOME=${JSON.stringify(directory)} ANIME_CLI=${JSON.stringify(fakeCli)}
    source ${JSON.stringify(tui)}
    _play() { return 0; }
    _play_and_record stream 'Title [Tập 03]' /anime poster 'Tập 07'
  `;
  const result = await run("/bin/bash", ["-c", script], { env: { TERM: "xterm-256color" } });

  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, "Title [Tập 07]");
});

test("episode loading preserves actionable CLI errors", async (t) => {
  const directory = await setup(t);
  const fakeCli = path.join(directory, "fake-cli");
  await writeFile(fakeCli, '#!/bin/bash\nprintf "HTTP 403: access denied\\n" >&2\nexit 1\n');
  await chmod(fakeCli, 0o755);
  const result = await run("/bin/bash", ["-c", `
    export ANIME_TUI_TESTING=1 HOME=${JSON.stringify(directory)} ANIME_CLI=${JSON.stringify(fakeCli)}
    source ${JSON.stringify(tui)}
    sleep() { :; }
    _pick_episode /anime Title
  `]);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /HTTP 403: access denied/);
});

test("stream lookup displays the CLI error after the spinner", async (t) => {
  const directory = await setup(t);
  const fakeCli = path.join(directory, "fake-cli");
  await writeFile(fakeCli, '#!/bin/bash\nprintf "Request timed out: check connection\\n" >&2\nexit 1\n');
  await chmod(fakeCli, 0o755);
  const result = await run("/bin/bash", ["-c", `
    export ANIME_TUI_TESTING=1 HOME=${JSON.stringify(directory)} ANIME_CLI=${JSON.stringify(fakeCli)}
    source ${JSON.stringify(tui)}
    _check_deps() { :; }
    _spinner() { :; }
    _pick_anime() { printf 'kimi\\n\\nTitle\\t/anime\\tposter\\n'; }
    _pick_episode() { printf 'Tập 05\\t/episode\\n'; }
    sleep() { exit 0; }
    run_tui
  `]);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stderr, /Request timed out: check connection/);
  assert.equal(result.stdout, "");
});

test("V18 progressive history requires both pipeline statuses", async (t) => {
  const directory = await setup(t);
  const fakeCli = path.join(directory, "fake-cli");
  const fakePlayer = path.join(directory, "fake-player");
  await writeFile(fakeCli, "#!/bin/bash\nprintf video\nexit 1\n");
  await writeFile(fakePlayer, "#!/bin/bash\ncat >/dev/null\nexit 0\n");
  await Promise.all([chmod(fakeCli, 0o755), chmod(fakePlayer, 0o755)]);
  const script = `
    export ANIME_TUI_TESTING=1 HOME=${JSON.stringify(directory)}
    export ANIME_CLI=${JSON.stringify(fakeCli)} PLAYER=${JSON.stringify(fakePlayer)}
    export ABYSS_DL_JAR=fake.jar ABYSS_PROGRESSIVE=1
    source ${JSON.stringify(tui)}
    tput() { :; }; clear() { :; }; _warn() { :; }; notify-send() { :; }
    _play https://abyssplayer.com/id
  `;
  const result = await run("/bin/bash", ["-c", script]);

  assert.equal(result.code, 1, result.stderr);
});

test("V21 progressive stdin playback enables mpv cache", async (t) => {
  const directory = await setup(t);
  const argsLog = path.join(directory, "player-args");
  const fakeCli = path.join(directory, "fake-cli");
  const fakePlayer = path.join(directory, "fake-player");
  await writeFile(fakeCli, "#!/bin/bash\nprintf video\n");
  await writeFile(fakePlayer, `#!/bin/bash
printf '%s\\n' "$@" >${JSON.stringify(argsLog)}
cat >/dev/null
`);
  await Promise.all([chmod(fakeCli, 0o755), chmod(fakePlayer, 0o755)]);
  const script = `
    export ANIME_TUI_TESTING=1 HOME=${JSON.stringify(directory)}
    export ANIME_CLI=${JSON.stringify(fakeCli)} PLAYER=${JSON.stringify(fakePlayer)}
    export ABYSS_DL_JAR=fake.jar ABYSS_PROGRESSIVE=1
    source ${JSON.stringify(tui)}
    tput() { :; }; clear() { :; }; _warn() { :; }; notify-send() { :; }
    _play https://abyssplayer.com/id
  `;
  const result = await run("/bin/bash", ["-c", script]);

  assert.equal(result.code, 0, result.stderr);
  assert.match(await readFile(argsLog, "utf8"), /^--cache=yes$/m);
});

test("history list is loaded before fzf starts", async (t) => {
  const directory = await setup(t);
  const bin = path.join(directory, "bin");
  await mkdir(bin, { recursive: true });

  const marker = path.join(directory, "cli-events");
  const resultFile = path.join(directory, "fzf-check");
  const fakeCli = path.join(directory, "fake-cli");
  const fakeFzf = path.join(bin, "fzf");

  // Node restores the terminal state it saw at startup when it exits. If it
  // overlaps with fzf, the restore can switch the tty back to canonical mode
  // and break arrow keys. The CLI must therefore finish before fzf starts.
  await writeFile(fakeCli, `#!/bin/bash
printf 'start\\n' >>${JSON.stringify(marker)}
sleep 0.4
printf 'Title\\t/anime\\tposter\\n'
printf 'done\\n' >>${JSON.stringify(marker)}
`);
  await writeFile(fakeFzf, `#!/bin/bash
if grep -qx done ${JSON.stringify(marker)}; then
  printf 'sequenced\\n' >${JSON.stringify(resultFile)}
else
  printf 'overlap\\n' >${JSON.stringify(resultFile)}
fi
cat >/dev/null
`);
  await Promise.all([chmod(fakeCli, 0o755), chmod(fakeFzf, 0o755)]);

  const script = `
    export ANIME_TUI_TESTING=1 HOME=${JSON.stringify(directory)}
    export ANIME_CLI=${JSON.stringify(fakeCli)}
    export PATH=${JSON.stringify(bin)}:$PATH
    source ${JSON.stringify(tui)}
    _pick_anime history
  `;
  const result = await run("/bin/bash", ["-c", script], { env: { TERM: "xterm-256color" } });

  assert.equal(result.code, 0, result.stderr);
  assert.equal(await readFile(resultFile, "utf8"), "sequenced\n");
});

test("Ctrl-E toggles back from completed to history", async t => {
  const home = await setup(t);
  const result = await run("bash", ["-c", `
    source ${JSON.stringify(tui)}
    _check_deps() { :; }
    _pick_anime() {
      echo "$1" >&2
      if [[ "$1" == search || "$1" == completed && ! -f "$HOME/toggled" ]]; then
        if [[ "$1" == completed ]]; then touch "$HOME/toggled"; fi
        printf '\\nctrl-e\\n'
      else
        return 130
      fi
    }
    run_tui
  `], { env: { HOME: home, ANIME_TUI_TESTING: "1", ANIME_TUI_ENV_FILE: "/dev/null" } });
  assert.equal(result.stderr, "search\ncompleted\nhistory\n");
});
