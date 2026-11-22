import type { FormatDescriptor, JobSnapshot } from '@shared/ipc';

export function bytes(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 10 || i === 0 ? 0 : 1)} ${units[i]}`;
}

export function duration(sec: number | undefined): string {
  if (!sec || !Number.isFinite(sec)) return '';
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

export function ago(ts: number | undefined): string {
  if (!ts) return '';
  const d = (Date.now() - ts) / 1000;
  if (d < 60) return 'just now';
  if (d < 3600) return `${Math.floor(d / 60)} min ago`;
  if (d < 86400) return `${Math.floor(d / 3600)} h ago`;
  return new Date(ts).toLocaleDateString();
}

export function elapsed(job: JobSnapshot): string {
  if (!job.startedAt) return '';
  const s = ((job.finishedAt ?? Date.now()) - job.startedAt) / 1000;
  return s < 10 ? `${s.toFixed(1)} s` : duration(s);
}

export const fileName = (p: string) => p.split(/[\\/]/).pop() ?? p;

export function formatName(formats: FormatDescriptor[] | undefined, id: string | undefined): string {
  if (!id) return '';
  return formats?.find((f) => f.id === id)?.name ?? id.toUpperCase();
}

export const shortName = (id: string | undefined) => (id ?? '').toUpperCase();

const CODE_HELP: Record<string, string> = {
  MISSING_TOOL: 'Install the tool listed on the Formats page, then retry.',
  MISSING_CODEC: 'This FFmpeg build lacks the encoder. Install a full FFmpeg build.',
  PERMISSION_DENIED: 'Choose an output folder you can write to, or check file permissions.',
  INSUFFICIENT_DISK_SPACE: 'Free up space on the output drive, then retry.',
  CORRUPT_INPUT: 'The file looks damaged. Try re-exporting it from the original app.',
  NO_CONVERTER_ROUTE: 'Pick another output format, or install a tool that adds this pair.',
  INTERRUPTED: 'The app closed mid-job. Retry to run it again.',
  TIMEOUT: 'The tool stopped responding. Retry, or try a smaller file.',
};
export const errorHelp = (code: string | undefined) => (code ? CODE_HELP[code] : undefined);
