import { MapFileData, MemorySection, MemoryRegion, ComponentSize, TreeNode, MemorySummary, MemoryUsage, ExecutionRegion } from '../parser/types';

export function buildRegionTree(data: MapFileData): TreeNode {
  const root: TreeNode = { name: 'root', children: [] };

  for (const loadRegion of data.loadRegions) {
    for (const execRegion of loadRegion.executionRegions) {
      const regionNode: TreeNode = {
        name: execRegion.name,
        children: [],
      };

      const groups = groupBy(execRegion.sections, s => s.objectName);

      for (const [objName, sections] of Object.entries(groups)) {
        const libMatch = objName.match(/^(.+?)\((.+?)\)$/);
        const displayName = libMatch ? `[${libMatch[1]}] ${libMatch[2]}` : objName;

        const objNode: TreeNode = {
          name: displayName,
          children: mergeSameNameEntries(sections
            .filter(s => s.size > 0)
            .map(s => ({
              name: s.functionName || s.sectionName,
              size: s.size,
              type: s.type,
              attr: s.attr,
              address: s.execAddr,
              objectFile: objName,
              category: classifySection(s),
            }))),
        };

        if (objNode.children!.length > 0) {
          regionNode.children!.push(objNode);
        }
      }

      if (regionNode.children!.length > 0) {
        root.children!.push(regionNode);
      }
    }
  }

  return root;
}

export function buildModuleTree(data: MapFileData): TreeNode {
  const root: TreeNode = { name: 'root', children: [] };
  const allComponents = [...data.componentSizes, ...data.libraryMembers];
  const categories = categorizeComponents(allComponents);

  for (const [category, components] of Object.entries(categories)) {
    const catNode: TreeNode = { name: category, children: [] };

    for (const comp of components) {
      const totalSize = comp.code + comp.roData + comp.rwData + comp.ziData;
      if (totalSize === 0) continue;

      const displayName = comp.objectName.replace(/\.o$/, '');
      const moduleNode: TreeNode = {
        name: comp.objectName,
        children: [
          ...(comp.code > 0 ? [{ name: displayName, size: comp.code, category: 'code' as const, objectFile: comp.objectName }] : []),
          ...(comp.roData > 0 ? [{ name: displayName + ' [RO]', size: comp.roData, category: 'rodata' as const, objectFile: comp.objectName }] : []),
          ...(comp.rwData > 0 ? [{ name: displayName + ' [RW]', size: comp.rwData, category: 'rwdata' as const, objectFile: comp.objectName }] : []),
          ...(comp.ziData > 0 ? [{ name: displayName + ' [ZI]', size: comp.ziData, category: 'zidata' as const, objectFile: comp.objectName }] : []),
        ],
      };
      catNode.children!.push(moduleNode);
    }

    if (catNode.children!.length > 0) {
      root.children!.push(catNode);
    }
  }

  return root;
}

export function buildMemorySummary(data: MapFileData, overrides?: { romSize?: number; ramSize?: number }): MemorySummary {
  // GNU ld: use memoryRegions + section addresses to determine ROM/RAM totals
  if (data.memoryRegions && data.memoryRegions.length > 0) {
    const execRegions = data.loadRegions[0]?.executionRegions || [];

    // Find which memory region each section belongs to by address
    function findRegion(addr: number): MemoryRegion | undefined {
      return data.memoryRegions!.find(r =>
        r.length > 0 && addr >= r.origin && addr < r.origin + r.length
      );
    }

    // ROM region = where .text lives; RAM region = where .data/.bss lives
    const textSection = execRegions.find(r => r.name === '.text' || r.name.includes('flash.text') || r.name.includes('iram0.text'));
    const dataSection = execRegions.find(r => r.name === '.data' || r.name.includes('dram0.data'));
    const bssSection = execRegions.find(r => r.name === '.bss' || r.name.includes('dram0.bss'));

    const romRegion = textSection ? findRegion(textSection.execBase) : undefined;
    const ramRegion = (dataSection ? findRegion(dataSection.execBase) : undefined)
      || (bssSection ? findRegion(bssSection.execBase) : undefined);

    const romTotal = (overrides?.romSize && overrides.romSize > 0) ? overrides.romSize * 1024 : (romRegion?.length || 0);
    const ramTotal = (overrides?.ramSize && overrides.ramSize > 0) ? overrides.ramSize * 1024 : (ramRegion?.length || 0);
    const romUsed = data.grandTotals.totalROM;
    const ramUsed = data.grandTotals.totalRW;

    return {
      rom: { used: romUsed, total: romTotal, percent: romTotal > 0 ? (romUsed / romTotal) * 100 : 0 },
      ram: { used: ramUsed, total: ramTotal, percent: ramTotal > 0 ? (ramUsed / ramTotal) * 100 : 0 },
    };
  }

  // Keil: use execution regions
  const execRegions = data.loadRegions.flatMap(r => r.executionRegions);
  const romRegion = execRegions.find(r =>
    r.name.includes('IROM') || r.execBase >= 0x08000000 && r.execBase < 0x20000000
  );
  const ramRegions = execRegions
    .filter(isRamExecutionRegion)
    .map(buildRegionUsage);
  const ramUsedFromRegions = ramRegions.reduce((sum, r) => sum + r.used, 0);
  const ramTotalFromRegions = ramRegions.reduce((sum, r) => sum + r.total, 0);

  const romTotal = (overrides?.romSize && overrides.romSize > 0) ? overrides.romSize * 1024 : romRegion?.maxSize || 0;
  const ramTotal = (overrides?.ramSize && overrides.ramSize > 0) ? overrides.ramSize * 1024 : ramTotalFromRegions;
  const romUsed = data.grandTotals.totalROM;
  const ramUsed = ramUsedFromRegions > 0 ? ramUsedFromRegions : data.grandTotals.totalRW;

  return {
    rom: { used: romUsed, total: romTotal, percent: romTotal > 0 ? (romUsed / romTotal) * 100 : 0 },
    ram: { used: ramUsed, total: ramTotal, percent: ramTotal > 0 ? (ramUsed / ramTotal) * 100 : 0 },
    ramRegions,
  };
}

function isRamExecutionRegion(region: ExecutionRegion): boolean {
  if (region.name.includes('IROM')) return false;
  if (/IRAM|SRAM|RAM/i.test(region.name)) return true;
  if (region.sections.some(s => s.attr === 'RW' || s.type === 'Zero')) return true;
  return region.execBase >= 0x10000000 && region.execBase < 0x40000000;
}

function buildRegionUsage(region: ExecutionRegion): MemoryUsage {
  const used = region.sections
    .filter(s => s.size > 0 && (s.attr === 'RW' || s.type === 'Zero' || s.type === 'PAD'))
    .reduce((sum, s) => sum + s.size, 0);
  const total = region.maxSize || region.size || used;
  return {
    name: region.name,
    used,
    total,
    percent: total > 0 ? (used / total) * 100 : 0,
  };
}

function classifySection(s: MemorySection): 'code' | 'rodata' | 'rwdata' | 'zidata' | 'pad' {
  if (s.type === 'PAD') return 'pad';
  if (s.type === 'Code') return 'code';
  if (s.type === 'Zero') return 'zidata';
  if (s.attr === 'RO') return 'rodata';
  return 'rwdata';
}

function categorizeComponents(components: ComponentSize[]): Record<string, ComponentSize[]> {
  const result: Record<string, ComponentSize[]> = {};

  for (const comp of components) {
    let category: string;
    if (comp.library) {
      if (/^lib(gcc|c|m|stdc\+\+|gloss|nosys)\.a$/.test(comp.library)) {
        category = 'Compiler Library';
      } else if (/^lib(esp_|driver|hal|soc|freertos|xtensa|riscv)/.test(comp.library)) {
        category = 'ESP-IDF System';
      } else if (/^lib(lwip|mbedtls|mqtt|nghttp|cjson|protobuf)/.test(comp.library)) {
        category = 'Third Party';
      } else if (/^lib(lvgl|lv_|lfs)/.test(comp.library)) {
        category = 'Third Party';
      } else if (/^lib/.test(comp.library) && comp.objectName.includes('.a(')) {
        category = 'System Library';
      } else {
        category = 'Compiler Library';
      }
    } else if (/^(at32f|stm32|gd32)\d+/i.test(comp.objectName)) {
      category = 'Chip Library';
    } else if (/usb|hid|winusb|usbd_/i.test(comp.objectName)) {
      category = 'USB/Middleware';
    } else if (/^lv_|^lfs|lvgl/i.test(comp.objectName)) {
      category = 'Third Party';
    } else {
      category = 'User Code';
    }

    if (!result[category]) result[category] = [];
    result[category].push(comp);
  }

  return result;
}

function groupBy<T>(arr: T[], keyFn: (item: T) => string): Record<string, T[]> {
  const result: Record<string, T[]> = {};
  for (const item of arr) {
    const key = keyFn(item);
    if (!result[key]) result[key] = [];
    result[key].push(item);
  }
  return result;
}

/** Merge entries with the same name (e.g. .literal.foo + .text.foo) by summing their sizes */
function mergeSameNameEntries(entries: TreeNode[]): TreeNode[] {
  const map = new Map<string, TreeNode>();
  for (const entry of entries) {
    const existing = map.get(entry.name);
    if (existing && existing.size !== undefined && entry.size !== undefined) {
      existing.size += entry.size;
      // Keep the .text address (code) over .literal address
      if (entry.address !== undefined && entry.size > existing.size - entry.size) {
        existing.address = entry.address;
      }
    } else {
      map.set(entry.name, { ...entry });
    }
  }
  return [...map.values()];
}
