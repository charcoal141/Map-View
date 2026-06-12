import { MapFileData, MemorySection, MemoryRegion, ComponentSize, TreeNode, MemorySummary, SizeCategory } from '../parser/types';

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
  const libraryModules = new Map<string, ComponentSize[]>();
  const objectModules: ComponentSize[] = [];
  const hasLibraryMembers = data.libraryMembers.length > 0;

  for (const comp of data.libraryMembers) {
    if (componentTotal(comp) === 0) continue;
    const library = comp.library || extractLibraryName(comp.objectName);
    if (!library) {
      objectModules.push(comp);
      continue;
    }
    if (!libraryModules.has(library)) libraryModules.set(library, []);
    libraryModules.get(library)!.push(comp);
  }

  for (const comp of data.componentSizes) {
    if (componentTotal(comp) === 0) continue;
    if (comp.library) {
      if (hasLibraryMembers) continue;
      if (!libraryModules.has(comp.library)) libraryModules.set(comp.library, []);
      libraryModules.get(comp.library)!.push(comp);
    } else {
      objectModules.push(comp);
    }
  }

  for (const comp of data.librarySizes) {
    if (componentTotal(comp) === 0) continue;
    const library = comp.library || comp.objectName;
    if (libraryModules.has(library)) continue;
    libraryModules.set(library, [comp]);
  }

  const libraryNodes = [...libraryModules.entries()]
    .map(([library, components]) => buildLibraryModuleNode(library, components))
    .sort(compareNodeSizeDesc);

  const objectNodes = objectModules
    .map(buildStandaloneModuleNode)
    .sort(compareNodeSizeDesc);

  if (libraryNodes.length > 0) {
    root.children!.push(buildGroupNode('Libraries', libraryNodes));
  }
  if (objectNodes.length > 0) {
    root.children!.push(buildGroupNode('Objects', objectNodes));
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
  const romRegion = data.loadRegions[0]?.executionRegions.find(r =>
    r.name.includes('IROM') || r.execBase >= 0x08000000 && r.execBase < 0x20000000
  );
  const ramRegion = data.loadRegions[0]?.executionRegions.find(r =>
    r.name.includes('IRAM') || r.execBase >= 0x20000000
  );

  const romTotal = (overrides?.romSize && overrides.romSize > 0) ? overrides.romSize * 1024 : romRegion?.maxSize || 0;
  const ramTotal = (overrides?.ramSize && overrides.ramSize > 0) ? overrides.ramSize * 1024 : ramRegion?.maxSize || 0;
  const romUsed = data.grandTotals.totalROM;
  const ramUsed = data.grandTotals.totalRW;

  return {
    rom: { used: romUsed, total: romTotal, percent: romTotal > 0 ? (romUsed / romTotal) * 100 : 0 },
    ram: { used: ramUsed, total: ramTotal, percent: ramTotal > 0 ? (ramUsed / ramTotal) * 100 : 0 },
  };
}

function classifySection(s: MemorySection): SizeCategory {
  if (s.type === 'PAD') return 'pad';
  if (s.type === 'Code') return 'code';
  if (s.type === 'Zero') return 'zidata';
  if (s.attr === 'RO') return 'rodata';
  return 'rwdata';
}

type SizeStats = NonNullable<TreeNode['stats']>;

function buildLibraryModuleNode(library: string, components: ComponentSize[]): TreeNode {
  const children = components
    .map(comp => buildObjectNode(comp))
    .filter((node): node is TreeNode => !!node)
    .sort(compareNodeSizeDesc);

  return {
    name: library,
    kind: 'module',
    library,
    stats: sumNodeStats(children),
    children,
  };
}

function buildStandaloneModuleNode(comp: ComponentSize): TreeNode {
  const stats = statsFromComponent(comp);
  return {
    name: displayObjectName(comp),
    kind: 'module',
    objectFile: comp.objectName,
    stats,
    children: buildSizeLeaves(comp, displayObjectName(comp)),
  };
}

function buildObjectNode(comp: ComponentSize): TreeNode | undefined {
  if (componentTotal(comp) === 0) return undefined;
  const displayName = comp.member || extractArchiveMember(comp.objectName) || displayObjectName(comp);
  const stats = statsFromComponent(comp);
  return {
    name: displayName,
    kind: 'object',
    objectFile: comp.objectName,
    library: comp.library,
    stats,
    children: buildSizeLeaves(comp, displayName),
  };
}

function buildSizeLeaves(comp: ComponentSize, ownerName: string): TreeNode[] {
  const leaves: TreeNode[] = [];
  addSizeLeaf(leaves, 'Code', comp.code, 'code', comp.objectName);
  addSizeLeaf(leaves, 'RO Data', comp.roData, 'rodata', comp.objectName);
  addSizeLeaf(leaves, 'RW Data', comp.rwData, 'rwdata', comp.objectName);
  addSizeLeaf(leaves, 'ZI Data', comp.ziData, 'zidata', comp.objectName);
  return leaves.map(leaf => ({ ...leaf, name: `${ownerName} ${leaf.name}` }));
}

function addSizeLeaf(nodes: TreeNode[], name: string, size: number, category: SizeCategory, objectFile: string) {
  if (size <= 0) return;
  nodes.push({
    name,
    size,
    category,
    objectFile,
    kind: 'section',
  });
}

function buildGroupNode(name: string, children: TreeNode[]): TreeNode {
  return {
    name,
    kind: 'group',
    stats: sumNodeStats(children),
    children,
  };
}

function sumNodeStats(nodes: TreeNode[]): SizeStats {
  return nodes.reduce((stats, node) => addStats(stats, node.stats), emptyStats());
}

function statsFromComponent(comp: ComponentSize): SizeStats {
  const stats = emptyStats();
  stats.code = comp.code;
  stats.roData = comp.roData;
  stats.rwData = comp.rwData;
  stats.ziData = comp.ziData;
  finalizeStats(stats);
  return stats;
}

function addStats(target: SizeStats, source?: SizeStats): SizeStats {
  if (!source) return target;
  target.code += source.code;
  target.roData += source.roData;
  target.rwData += source.rwData;
  target.ziData += source.ziData;
  finalizeStats(target);
  return target;
}

function emptyStats(): SizeStats {
  return { code: 0, roData: 0, rwData: 0, ziData: 0, rom: 0, ram: 0, total: 0 };
}

function finalizeStats(stats: SizeStats) {
  stats.rom = stats.code + stats.roData + stats.rwData;
  stats.ram = stats.rwData + stats.ziData;
  stats.total = stats.code + stats.roData + stats.rwData + stats.ziData;
}

function componentTotal(comp: ComponentSize): number {
  return comp.code + comp.roData + comp.rwData + comp.ziData;
}

function compareNodeSizeDesc(a: TreeNode, b: TreeNode): number {
  return (b.stats?.total || nodeSize(b)) - (a.stats?.total || nodeSize(a));
}

function nodeSize(node: TreeNode): number {
  if (node.size !== undefined) return node.size;
  return node.children?.reduce((sum, child) => sum + nodeSize(child), 0) || 0;
}

function displayObjectName(comp: ComponentSize): string {
  return comp.objectName.replace(/\.(o|obj)$/, '');
}

function extractLibraryName(objectName: string): string | undefined {
  const match = objectName.match(/^(.+?\.a)\(.+\)$/);
  return match ? match[1] : undefined;
}

function extractArchiveMember(objectName: string): string | undefined {
  const match = objectName.match(/^.+?\.a\((.+)\)$/);
  return match ? match[1] : undefined;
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
