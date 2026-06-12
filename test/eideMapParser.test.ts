import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { parseMapFile } from '../src/parser';
import { buildMemorySummary, buildRegionTree } from '../src/transformer/treeBuilder';

describe('EIDE/ArmLink map parsing', () => {
  it('parses execution regions and memory sections from EIDE map files', () => {
    const mapPath = path.join(__dirname, 'fixtures', 'eide-arm-link-map.txt');
    const data = parseMapFile(fs.readFileSync(mapPath, 'utf8'));
    const execRegions = data.loadRegions.flatMap(region => region.executionRegions);
    const sectionCount = execRegions.reduce((sum, region) => sum + region.sections.length, 0);
    const regionTree = buildRegionTree(data);

    expect(data.loadRegions.length).toBeGreaterThan(0);
    expect(execRegions.length).toBeGreaterThan(0);
    expect(sectionCount).toBeGreaterThan(0);
    expect(regionTree.children?.length).toBeGreaterThan(0);
    expect(execRegions.map(region => region.name)).toContain('ER_IROM1');
    expect(execRegions.map(region => region.name)).toContain('RW_IRAM1');
  });

  it('reports RAM usage per execution region instead of folding absolute regions into RW_IRAM1', () => {
    const mapPath = path.join(__dirname, 'fixtures', 'eide-arm-link-map.txt');
    const data = parseMapFile(fs.readFileSync(mapPath, 'utf8'));
    const summary = buildMemorySummary(data);

    expect(summary.ram.used).toBe(131136);
    expect(summary.ram.total).toBe(114688 + 65536 + 65536);
    expect(summary.ram.percent).toBeCloseTo(131136 / (114688 + 65536 + 65536) * 100, 2);
    expect(summary.ramRegions).toEqual([
      { name: 'RW_IRAM1', used: 64, total: 114688, percent: 64 / 114688 * 100 },
      { name: 'ER$$.ARM.__AT_0x10000000', used: 65536, total: 65536, percent: 100 },
      { name: 'ER$$.ARM.__AT_0x20020000', used: 65536, total: 65536, percent: 100 },
    ]);
  });
});
