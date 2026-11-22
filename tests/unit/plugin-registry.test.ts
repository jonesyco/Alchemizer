import { describe, expect, it } from 'vitest';
import { BUILTIN_FORMATS } from '@core/domain/catalog';
import { FormatRegistry } from '@core/application/format-registry';
import { PluginRegistry } from '@core/application/plugin-registry';
import { fakePlugin } from './fakes';

const setup = () => {
  const formats = new FormatRegistry(BUILTIN_FORMATS);
  return { formats, registry: new PluginRegistry(formats) };
};

describe('PluginRegistry', () => {
  it('rejects plugins that reference unknown formats', () => {
    const { registry } = setup();
    expect(() => registry.register(fakePlugin('bad', ['nope'], ['pdf']))).toThrow(/unknown format/);
  });

  it('rejects duplicate plugin ids', () => {
    const { registry } = setup();
    registry.register(fakePlugin('a', ['md'], ['html']));
    expect(() => registry.register(fakePlugin('a', ['md'], ['html']))).toThrow(/already registered/);
  });

  it('prefers a direct route', () => {
    const { registry } = setup();
    registry.register(fakePlugin('md-html', ['md'], ['html']));
    registry.register(fakePlugin('html-pdf', ['html'], ['pdf']));
    registry.register(fakePlugin('md-pdf', ['md'], ['pdf'], { priority: 1 }));
    const route = registry.planRoute('md', 'pdf')!;
    expect(route.map((s) => s.plugin.id)).toEqual(['md-pdf']);
  });

  it('chains plugins through intermediate formats', () => {
    const { registry } = setup();
    registry.register(fakePlugin('docx-html', ['docx'], ['html']));
    registry.register(fakePlugin('html-pdf', ['html'], ['pdf']));
    const route = registry.planRoute('docx', 'pdf')!;
    expect(route.map((s) => `${s.from}>${s.to}`)).toEqual(['docx>html', 'html>pdf']);
  });

  it('picks the highest-priority plugin among equal-length routes', () => {
    const { registry } = setup();
    registry.register(fakePlugin('weak', ['docx'], ['pdf'], { priority: 10 }));
    registry.register(fakePlugin('strong', ['docx'], ['pdf'], { priority: 90 }));
    expect(registry.planRoute('docx', 'pdf')![0]!.plugin.id).toBe('strong');
  });

  it('respects canConvert sparse matrices', () => {
    const { registry } = setup();
    const p = { ...fakePlugin('office', ['docx', 'xlsx'], ['pdf', 'csv']), canConvert: (f: string, t: string) => !(f === 'docx' && t === 'csv') };
    registry.register(p);
    expect(registry.planRoute('docx', 'csv')).toBeNull();
    expect(registry.planRoute('xlsx', 'csv')).not.toBeNull();
  });

  it('returns null when no route exists within the hop limit', () => {
    const { registry } = setup();
    registry.register(fakePlugin('a', ['md'], ['html']));
    expect(registry.planRoute('md', 'mp3')).toBeNull();
  });

  it('lists reachable outputs and excludes self unless directly supported', () => {
    const { registry } = setup();
    registry.register(fakePlugin('a', ['md'], ['html']));
    registry.register(fakePlugin('b', ['html'], ['pdf', 'md']));
    expect(registry.reachableFrom('md').sort()).toEqual(['html', 'pdf']);
    registry.register(fakePlugin('png', ['png'], ['png', 'jpg'], { category: 'image' }));
    expect(registry.reachableFrom('png').sort()).toEqual(['jpg', 'png']);
  });
});
