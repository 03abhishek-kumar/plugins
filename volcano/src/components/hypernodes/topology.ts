/*
 * Copyright 2026 The Kubernetes Authors
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { units } from '@kinvolk/headlamp-plugin/lib/Utils';
import type {
  HyperNodeLabelSelectorRequirement,
  HyperNodeMember,
  HyperNodeMemberSelector,
  KubeVolcanoHyperNode,
} from '../../resources/hypernode';

/**
 * Helpers that resolve which Nodes a HyperNode covers and sum their allocatable resources.
 *
 * Member resolution follows Volcano: Node members match nodes by exact name, by an unanchored
 * regular expression on the node name, or by a label selector on node labels, and HyperNode
 * members match other HyperNodes by exact name only.
 * @see https://github.com/volcano-sh/volcano/blob/master/pkg/util/hypernode/member_selector.go
 * @see https://github.com/volcano-sh/volcano/blob/master/pkg/scheduler/api/hyper_node_info.go
 */

/** Node fields the topology helpers use. */
export interface TopologyNode {
  name: string;
  labels: Record<string, string>;
  allocatable: Record<string, string>;
}

/** HyperNode fields the topology helpers use. */
export interface TopologyHyperNode {
  name: string;
  tier: number;
  tierName?: string;
  members: HyperNodeMember[];
}

/** HyperNodes and Nodes of one cluster, indexed by name. */
export interface TopologyIndex {
  hyperNodes: Map<string, TopologyHyperNode>;
  nodes: Map<string, TopologyNode>;
}

/** Nodes a HyperNode covers. */
export interface HyperNodeCoverage {
  /** Names of the covered nodes, sorted and without duplicates. */
  nodeNames: string[];
  /** Covered names with no matching Node object, from exact-match members. */
  missingNodeNames: string[];
  /** Whether a HyperNode member points back to one of its ancestors. */
  hasCycle: boolean;
}

/** Allocatable resources summed over a set of nodes. */
export interface AllocatableSummary {
  /** CPU in cores. */
  cpuCores: number;
  /** Memory in bytes. */
  memoryBytes: number;
  /** Total GPUs across every `*.com/gpu` resource. */
  gpus: number;
  /** GPUs per resource name, for example `nvidia.com/gpu`. */
  gpusByResource: Record<string, number>;
  /** Number of Node objects that were summed. */
  nodeCount: number;
}

/**
 * Converts a Node object into the shape the topology helpers use.
 *
 * @param node Node JSON, for example `node.jsonData`.
 * @returns Name, labels and allocatable resources of the node.
 */
export function toTopologyNode(node: {
  metadata: { name: string; labels?: Record<string, string> };
  status?: { allocatable?: object };
}): TopologyNode {
  return {
    name: node.metadata.name,
    labels: node.metadata.labels ?? {},
    allocatable: Object.fromEntries(
      Object.entries(node.status?.allocatable ?? {}).map(([key, value]) => [key, String(value)])
    ),
  };
}

/**
 * Converts a HyperNode object into the shape the topology helpers use.
 *
 * @param hyperNode HyperNode JSON, for example `hyperNode.jsonData`.
 * @returns Name, tier, tier name and members of the HyperNode.
 */
export function toTopologyHyperNode(hyperNode: KubeVolcanoHyperNode): TopologyHyperNode {
  return {
    name: hyperNode.metadata.name,
    tier: hyperNode.spec?.tier ?? 0,
    tierName: hyperNode.spec?.tierName,
    members: hyperNode.spec?.members ?? [],
  };
}

/**
 * Indexes the HyperNodes and Nodes of one cluster by name.
 *
 * @param hyperNodes HyperNodes of the cluster.
 * @param nodes Nodes of the cluster.
 * @returns Topology index.
 */
export function createTopologyIndex(
  hyperNodes: TopologyHyperNode[],
  nodes: TopologyNode[]
): TopologyIndex {
  return {
    hyperNodes: new Map(hyperNodes.map(hyperNode => [hyperNode.name, hyperNode])),
    nodes: new Map(nodes.map(node => [node.name, node])),
  };
}

/**
 * Compiles a member's regular expression the way Volcano uses it: unanchored, so it matches
 * anywhere in the name.
 *
 * @param pattern Regular expression from `regexMatch.pattern`.
 * @returns Compiled expression, or `null` when it is invalid. Volcano matches nothing then.
 */
export function compileMemberPattern(pattern: string): RegExp | null {
  try {
    return new RegExp(pattern);
  } catch {
    return null;
  }
}

/**
 * Checks one label selector requirement against a set of labels.
 *
 * @param labels Labels of the object.
 * @param requirement Requirement to check.
 * @returns Whether the labels satisfy it, or `undefined` for an unknown operator.
 */
function matchesRequirement(
  labels: Record<string, string>,
  { key, operator, values = [] }: HyperNodeLabelSelectorRequirement
): boolean | undefined {
  const hasKey = Object.prototype.hasOwnProperty.call(labels, key);

  switch (operator) {
    case 'In':
      return hasKey && values.includes(labels[key]);
    case 'NotIn':
      return !hasKey || !values.includes(labels[key]);
    case 'Exists':
      return hasKey;
    case 'DoesNotExist':
      return !hasKey;
    default:
      return undefined;
  }
}

/**
 * Checks a `labelMatch` selector against a set of labels, with Kubernetes label selector
 * semantics. Like Volcano, an empty selector or one with an unknown operator matches nothing.
 *
 * @param labels Labels of the object.
 * @param labelMatch Label selector of the member.
 * @returns Whether the labels match the selector.
 */
export function matchesLabelSelector(
  labels: Record<string, string>,
  labelMatch: NonNullable<HyperNodeMemberSelector['labelMatch']>
): boolean {
  const matchLabels = Object.entries(labelMatch.matchLabels ?? {});
  const matchExpressions = labelMatch.matchExpressions ?? [];

  if (!matchLabels.length && !matchExpressions.length) {
    return false;
  }

  return (
    matchLabels.every(([key, value]) => labels[key] === value) &&
    matchExpressions.every(requirement => matchesRequirement(labels, requirement) === true)
  );
}

/**
 * Returns the node names a Node member selects. Exact-match names are returned even when no
 * such Node exists, as Volcano does.
 *
 * @param selector Selector of a Node member.
 * @param nodes Nodes of the cluster.
 * @returns Selected node names.
 */
export function getNodeMemberNames(
  selector: HyperNodeMemberSelector | undefined,
  nodes: Iterable<TopologyNode>
): string[] {
  const names = new Set<string>();
  if (!selector) {
    return [];
  }

  if (selector.exactMatch?.name) {
    names.add(selector.exactMatch.name);
  }

  const pattern = selector.regexMatch?.pattern
    ? compileMemberPattern(selector.regexMatch.pattern)
    : null;
  const labelMatch = selector.labelMatch;

  for (const node of nodes) {
    if (pattern?.test(node.name) || (labelMatch && matchesLabelSelector(node.labels, labelMatch))) {
      names.add(node.name);
    }
  }

  return [...names];
}

/**
 * Returns the name of the HyperNode a HyperNode member points to. Volcano only resolves
 * HyperNode members by exact name, so regex and label HyperNode members select nothing.
 *
 * @param member Member of a HyperNode.
 * @returns Name of the member HyperNode, or `undefined`.
 */
export function getHyperNodeMemberName(member: HyperNodeMember): string | undefined {
  return member.type === 'HyperNode' ? member.selector?.exactMatch?.name || undefined : undefined;
}

/**
 * Collects the nodes of a HyperNode and its member HyperNodes into `nodeNames`.
 *
 * @returns Whether a cycle was found below this HyperNode.
 */
function collectNodeNames(
  name: string,
  index: TopologyIndex,
  ancestors: Set<string>,
  nodeNames: Set<string>
): boolean {
  if (ancestors.has(name)) {
    return true;
  }

  const hyperNode = index.hyperNodes.get(name);
  if (!hyperNode) {
    return false;
  }

  ancestors.add(name);
  let hasCycle = false;

  for (const member of hyperNode.members) {
    if (member.type === 'Node') {
      getNodeMemberNames(member.selector, index.nodes.values()).forEach(node =>
        nodeNames.add(node)
      );
      continue;
    }

    const child = getHyperNodeMemberName(member);
    if (child && collectNodeNames(child, index, ancestors, nodeNames)) {
      hasCycle = true;
    }
  }

  ancestors.delete(name);
  return hasCycle;
}

/**
 * Resolves every Node a HyperNode covers, following member HyperNodes down the tiers.
 *
 * @param name Name of the HyperNode.
 * @param index HyperNodes and Nodes of its cluster.
 * @returns Covered node names, the ones without a Node object, and whether a cycle was found.
 */
export function resolveHyperNodeNodes(name: string, index: TopologyIndex): HyperNodeCoverage {
  const nodeNames = new Set<string>();
  const hasCycle = collectNodeNames(name, index, new Set(), nodeNames);
  const sorted = [...nodeNames].sort();

  return {
    nodeNames: sorted,
    missingNodeNames: sorted.filter(node => !index.nodes.has(node)),
    hasCycle,
  };
}

/**
 * Whether an allocatable resource is a GPU, such as `nvidia.com/gpu` or `amd.com/gpu`.
 *
 * @param resourceName Allocatable resource name.
 * @returns Whether it ends in `.com/gpu`.
 */
export function isGpuResource(resourceName: string) {
  return /\.com\/gpu$/.test(resourceName);
}

/**
 * Sums the allocatable CPU, memory and GPUs of the given nodes. Names without a Node object
 * are skipped. Quantities are parsed with Headlamp's unit helpers.
 *
 * @param nodeNames Names of the nodes to sum.
 * @param index HyperNodes and Nodes of the cluster.
 * @returns Summed allocatable resources.
 */
export function sumAllocatable(nodeNames: string[], index: TopologyIndex): AllocatableSummary {
  const summary: AllocatableSummary = {
    cpuCores: 0,
    memoryBytes: 0,
    gpus: 0,
    gpusByResource: {},
    nodeCount: 0,
  };

  for (const name of new Set(nodeNames)) {
    const node = index.nodes.get(name);
    if (!node) {
      continue;
    }

    summary.nodeCount += 1;
    summary.cpuCores += units.parseCpu(node.allocatable.cpu ?? '') / units.TO_ONE_CPU;
    summary.memoryBytes += units.parseRam(node.allocatable.memory ?? '');

    for (const [resource, quantity] of Object.entries(node.allocatable)) {
      if (isGpuResource(resource)) {
        const count = parseFloat(quantity) || 0;
        summary.gpus += count;
        summary.gpusByResource[resource] = (summary.gpusByResource[resource] ?? 0) + count;
      }
    }
  }

  return summary;
}

/**
 * Formats a CPU amount in cores, with at most two decimals.
 *
 * @param cores CPU in cores.
 * @returns Text such as `32` or `1.5`.
 */
export function formatCpuCores(cores: number) {
  return String(Math.round(cores * 100) / 100);
}

/**
 * Formats a memory amount with Headlamp's binary units.
 *
 * @param bytes Memory in bytes.
 * @returns Text such as `45.3Gi`, or `0` when there is none.
 */
export function formatMemory(bytes: number) {
  if (!bytes) {
    return '0';
  }

  const { value, unit } = units.unparseRam(bytes);
  return `${value}${unit}`;
}

/**
 * Formats an allocatable summary on one line.
 *
 * @param summary Summed allocatable resources.
 * @returns Text such as `CPU 32 · Mem 45.3Gi · GPU 0`.
 */
export function formatAllocatableSummary(summary: AllocatableSummary) {
  return `CPU ${formatCpuCores(summary.cpuCores)} · Mem ${formatMemory(
    summary.memoryBytes
  )} · GPU ${summary.gpus}`;
}

/** One HyperNode in the topology tree. */
export interface HyperNodeTreeItem {
  name: string;
  /** The HyperNode, or `undefined` when a member points to a HyperNode that does not exist. */
  hyperNode?: TopologyHyperNode;
  /** Member HyperNodes, in member order. */
  children: HyperNodeTreeItem[];
  /** Nodes selected directly by this HyperNode's Node members, sorted. */
  nodeNames: string[];
  /** Whether this member points back to an ancestor. Such an item is not expanded. */
  isCycle: boolean;
}

/**
 * Returns the nodes a HyperNode selects with its own Node members, without its member
 * HyperNodes.
 *
 * @param hyperNode HyperNode.
 * @param index HyperNodes and Nodes of its cluster.
 * @returns Sorted node names.
 */
export function getDirectNodeNames(hyperNode: TopologyHyperNode, index: TopologyIndex) {
  const names = new Set<string>();
  hyperNode.members
    .filter(member => member.type === 'Node')
    .forEach(member =>
      getNodeMemberNames(member.selector, index.nodes.values()).forEach(node => names.add(node))
    );
  return [...names].sort();
}

function buildTreeItem(
  name: string,
  index: TopologyIndex,
  ancestors: Set<string>
): HyperNodeTreeItem {
  const hyperNode = index.hyperNodes.get(name);
  if (ancestors.has(name) || !hyperNode) {
    return { name, hyperNode, children: [], nodeNames: [], isCycle: ancestors.has(name) };
  }

  ancestors.add(name);
  const children = hyperNode.members
    .map(getHyperNodeMemberName)
    .filter((child): child is string => !!child)
    .map(child => buildTreeItem(child, index, ancestors));
  ancestors.delete(name);

  return {
    name,
    hyperNode,
    children,
    nodeNames: getDirectNodeNames(hyperNode, index),
    isCycle: false,
  };
}

/**
 * Returns the HyperNodes at the top of the topology: the ones no other HyperNode has as a
 * member. When every HyperNode is some other HyperNode's member, which only happens with a
 * cycle, the HyperNodes of the highest tier are used.
 *
 * @param index HyperNodes and Nodes of one cluster.
 * @returns Root names, highest tier first, then by name.
 */
export function getRootHyperNodeNames(index: TopologyIndex): string[] {
  const hyperNodes = [...index.hyperNodes.values()];
  const claimed = new Set(
    hyperNodes.flatMap(hyperNode =>
      hyperNode.members
        .map(getHyperNodeMemberName)
        .filter(child => child && child !== hyperNode.name)
    )
  );

  let roots = hyperNodes.filter(hyperNode => !claimed.has(hyperNode.name));
  if (!roots.length && hyperNodes.length) {
    const highestTier = Math.max(...hyperNodes.map(hyperNode => hyperNode.tier));
    roots = hyperNodes.filter(hyperNode => hyperNode.tier === highestTier);
  }

  return roots
    .sort((a, b) => b.tier - a.tier || a.name.localeCompare(b.name))
    .map(hyperNode => hyperNode.name);
}

/**
 * Builds the topology tree of one cluster: root HyperNodes, their member HyperNodes, and the
 * Nodes each HyperNode selects directly.
 *
 * @param index HyperNodes and Nodes of one cluster.
 * @returns One tree per root HyperNode.
 */
export function buildHyperNodeTree(index: TopologyIndex): HyperNodeTreeItem[] {
  return getRootHyperNodeNames(index).map(name => buildTreeItem(name, index, new Set()));
}

/**
 * Builds the topology tree below one HyperNode.
 *
 * @param name Name of the HyperNode.
 * @param index HyperNodes and Nodes of its cluster.
 * @returns The HyperNode's subtree, or `undefined` when it does not exist.
 */
export function buildHyperNodeSubtree(
  name: string,
  index: TopologyIndex
): HyperNodeTreeItem | undefined {
  return index.hyperNodes.has(name) ? buildTreeItem(name, index, new Set()) : undefined;
}
