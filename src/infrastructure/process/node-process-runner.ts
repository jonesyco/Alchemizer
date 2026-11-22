import { spawn } from 'node:child_process';
import { ConversionError } from '../../core/domain/errors';
import type { ProcessResult, ProcessRunner, RunOptions } from '../../core/application/ports';

const DEFAULT_MAX_BUFFER = 4 * 1024 * 1024;

/**
 * Spawns external tools safely:
 *  - shell: false, so file names are never interpreted as shell syntax;
 *  - a minimal environment, no stdin;
 *  - abort and timeout kill the whole process tree (LibreOffice forks);
 *  - stdout/stderr retention is capped so a chatty encoder can't eat memory.
 */
export class NodeProcessRunner implements ProcessRunner {
  run(executable: string, args: readonly string[], options: RunOptions = {}): Promise<ProcessResult> {
    const { signal, timeoutMs, cwd, env, onStdoutLine, onStderrLine } = options;
    const maxBuffer = options.maxBufferBytes ?? DEFAULT_MAX_BUFFER;

    return new Promise((resolvePromise, reject) => {
      if (signal?.aborted) return reject(new ConversionError('CANCELLED', 'The job was cancelled.'));

      const child = spawn(executable, [...args], {
        cwd,
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...minimalEnv(), ...env },
      });

      let stdout = '';
      let stderr = '';
      let outPartial = '';
      let errPartial = '';
      let timedOut = false;
      let settled = false;

      const append = (buf: string, chunk: string) => (buf.length + chunk.length > maxBuffer ? (buf + chunk).slice(-maxBuffer) : buf + chunk);
      const lines = (partial: string, chunk: string, cb?: (l: string) => void): string => {
        if (!cb) return '';
        const parts = (partial + chunk).split(/\r?\n|\r/);
        const rest = parts.pop() ?? '';
        for (const l of parts) if (l) cb(l);
        return rest;
      };

      child.stdout.setEncoding('utf8').on('data', (c: string) => {
        stdout = append(stdout, c);
        outPartial = lines(outPartial, c, onStdoutLine);
      });
      child.stderr.setEncoding('utf8').on('data', (c: string) => {
        stderr = append(stderr, c);
        errPartial = lines(errPartial, c, onStderrLine);
      });

      const kill = () => killTree(child.pid, () => child.kill('SIGKILL'));
      const onAbort = () => kill();
      signal?.addEventListener('abort', onAbort, { once: true });
      const timer = timeoutMs
        ? setTimeout(() => {
            timedOut = true;
            kill();
          }, timeoutMs)
        : undefined;

      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        fn();
      };

      child.on('error', (err: NodeJS.ErrnoException) =>
        finish(() =>
          reject(
            err.code === 'ENOENT'
              ? new ConversionError('MISSING_TOOL', `Required tool not found: ${executable}`)
              : new ConversionError('TOOL_FAILED', `Failed to start ${executable}`, err.message, { cause: err }),
          ),
        ),
      );
      child.on('close', (code) =>
        finish(() => {
          if (outPartial && onStdoutLine) onStdoutLine(outPartial);
          if (errPartial && onStderrLine) onStderrLine(errPartial);
          if (signal?.aborted) return reject(new ConversionError('CANCELLED', 'The job was cancelled.'));
          if (timedOut) return reject(new ConversionError('TIMEOUT', `${executable} took too long and was stopped.`));
          resolvePromise({ code, stdout, stderr });
        }),
      );
    });
  }
}

function killTree(pid: number | undefined, fallback: () => void): void {
  if (!pid) return fallback();
  if (process.platform === 'win32') {
    const k = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    k.on('error', fallback);
  } else {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      fallback();
    }
  }
}

/** Pass through only what tools need to run; don't leak the app's environment. */
function minimalEnv(): Record<string, string> {
  const keep = ['PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SYSTEMROOT', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'LANG', 'LC_ALL', 'FONTCONFIG_PATH', 'WINDIR', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData'];
  const env: Record<string, string> = {};
  for (const k of keep) {
    const v = process.env[k];
    if (v !== undefined) env[k] = v;
  }
  return env;
}

/** Throw a TOOL_FAILED error with the useful tail of stderr. */
export function assertExitOk(tool: string, result: ProcessResult): void {
  if (result.code === 0) return;
  const tail = result.stderr.trim().split(/\r?\n/).slice(-8).join('\n');
  throw new ConversionError('TOOL_FAILED', `${tool} failed (exit code ${result.code}).`, tail);
}
