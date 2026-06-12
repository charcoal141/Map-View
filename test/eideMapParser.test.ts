import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { parseMapFile } from '../src/parser';
import { buildModuleTree, buildRegionTree } from '../src/transformer/treeBuilder';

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
});

describe('GNU ld map parsing', () => {
  it('classifies allocatable sections without counting debug metadata as runtime size', () => {
    const map = `Archive member included

Memory Configuration

Name             Origin             Length             Attributes
FLASH            0x00001000         0x00100000         xr
RAM              0x20000000         0x00010000         rw

Linker script and memory map

.text           0x00001000       0x20
 .text.BsStaticEncrypt
                0x00001000       0x10 libfoo.a(static_cipher.o)
 .MIPS.stubs    0x00001010        0x8 libfoo.a(stub.o)
 .bss.real      0x00001018        0x8 libfoo.a(real_bss.o)
.pdr            0x00000000       0x40
 .pdr           0x00000000       0x40 libfoo.a(static_cipher.o)
.gnu.attributes 0x00000000       0x10
 .gnu.attributes
                0x00000000       0x10 libfoo.a(static_cipher.o)
.got            0x20000000        0x4
 .got           0x20000000        0x4 libfoo.a(got.o)
.dynamic        0x20000004        0x8
 .dynamic       0x20000004        0x8 libfoo.a(dyn.o)
.rodata         0x00001020        0x5
 .rodata.name   0x00001020        0x5 libfoo.a(ro.o)
.data           0x2000000c        0x6
 .data.value    0x2000000c        0x6 libfoo.a(data.o)
.bss            0x20000012        0x7
 .bss.value     0x20000012        0x7 libfoo.a(bss.o)
`;

    const data = parseMapFile(map);
    const moduleTree = buildModuleTree(data);
    const libraries = moduleTree.children?.find(node => node.name === 'Libraries');
    const libfoo = libraries?.children?.find(node => node.name === 'libfoo.a');

    expect(data.grandTotals.code).toBe(24);
    expect(data.grandTotals.roData).toBe(5);
    expect(data.grandTotals.rwData).toBe(18);
    expect(data.grandTotals.ziData).toBe(15);
    expect(data.grandTotals.totalROM).toBe(47);
    expect(data.grandTotals.totalRW).toBe(33);
    expect(libfoo?.stats).toMatchObject({
      code: 24,
      roData: 5,
      rwData: 18,
      ziData: 15,
      rom: 47,
      ram: 33,
      total: 62,
    });
    expect(libfoo?.children?.map(node => node.name)).toContain('static_cipher.o');
  });
});
