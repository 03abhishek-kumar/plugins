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

import type { HyperNodeMember } from '../../resources/hypernode';
import {
  buildHyperNodeSubtree,
  buildHyperNodeTree,
  compileMemberPattern,
  createTopologyIndex,
  formatAllocatableSummary,
  getNodeMemberNames,
  isGpuResource,
  matchesLabelSelector,
  resolveHyperNodeNodes,
  sumAllocatable,
  type TopologyHyperNode,
  type TopologyNode,
} from './topology';

const GiB = 1024 ** 3;

function node(
  name: string,
  labels: Record<string, string> = {},
  allocatable: Record<string, string> = { cpu: '16', memory: '16Gi' }
): TopologyNode {
  return { name, labels, allocatable };
}

function hyperNode(name: string, tier: number, members: HyperNodeMember[]): TopologyHyperNode {
  return { name, tier, members };
}

const exactNode = (name: string): HyperNodeMember => ({
  type: 'Node',
  selector: { exactMatch: { name } },
});
const exactHyperNode = (name: string): HyperNodeMember => ({
  type: 'HyperNode',
  selector: { exactMatch: { name } },
});

const nodes = [
  node('worker-1', { rack: 'a', zone: 'z1' }),
  node('worker-2', { rack: 'a', zone: 'z2' }),
  node('gpu-1', { rack: 'b', accelerator: 'nvidia' }),
];

describe('getNodeMemberNames', () => {
  it('returns the exactMatch name, even when no such Node exists', () => {
    expect(getNodeMemberNames({ exactMatch: { name: 'worker-1' } }, nodes)).toEqual(['worker-1']);
    expect(getNodeMemberNames({ exactMatch: { name: 'gone' } }, nodes)).toEqual(['gone']);
  });

  it('matches regexMatch anywhere in the name, like Go regexp MatchString', () => {
    expect(getNodeMemberNames({ regexMatch: { pattern: 'worker-.*' } }, nodes)).toEqual([
      'worker-1',
      'worker-2',
    ]);
    expect(getNodeMemberNames({ regexMatch: { pattern: '2' } }, nodes)).toEqual(['worker-2']);
    expect(getNodeMemberNames({ regexMatch: { pattern: '^gpu-1$' } }, nodes)).toEqual(['gpu-1']);
  });

  it('matches nothing for an invalid regexMatch pattern', () => {
    expect(compileMemberPattern('worker-[')).toBeNull();
    expect(getNodeMemberNames({ regexMatch: { pattern: 'worker-[' } }, nodes)).toEqual([]);
  });

  it('matches labelMatch against node labels', () => {
    expect(getNodeMemberNames({ labelMatch: { matchLabels: { rack: 'a' } } }, nodes)).toEqual([
      'worker-1',
      'worker-2',
    ]);
  });

  it('returns nothing without a selector', () => {
    expect(getNodeMemberNames(undefined, nodes)).toEqual([]);
  });
});

describe('matchesLabelSelector', () => {
  const labels = { rack: 'a', zone: 'z1' };

  it('requires every matchLabels pair', () => {
    expect(matchesLabelSelector(labels, { matchLabels: { rack: 'a', zone: 'z1' } })).toBe(true);
    expect(matchesLabelSelector(labels, { matchLabels: { rack: 'a', zone: 'z2' } })).toBe(false);
  });

  it.each([
    ['In', { key: 'zone', operator: 'In', values: ['z1', 'z2'] }, true],
    ['In without the key', { key: 'gpu', operator: 'In', values: ['x'] }, false],
    ['NotIn', { key: 'zone', operator: 'NotIn', values: ['z1'] }, false],
    ['NotIn without the key', { key: 'gpu', operator: 'NotIn', values: ['x'] }, true],
    ['Exists', { key: 'rack', operator: 'Exists' }, true],
    ['DoesNotExist', { key: 'rack', operator: 'DoesNotExist' }, false],
    ['an unknown operator', { key: 'rack', operator: 'Gt', values: ['1'] }, false],
  ])('handles %s', (_, requirement, expected) => {
    expect(matchesLabelSelector(labels, { matchExpressions: [requirement] })).toBe(expected);
  });

  it('ANDs matchLabels and matchExpressions', () => {
    expect(
      matchesLabelSelector(labels, {
        matchLabels: { rack: 'a' },
        matchExpressions: [{ key: 'zone', operator: 'In', values: ['z2'] }],
      })
    ).toBe(false);
  });

  it('matches nothing for an empty selector, like Volcano', () => {
    expect(matchesLabelSelector(labels, {})).toBe(false);
  });
});

describe('resolveHyperNodeNodes', () => {
  it('follows HyperNode members through two tiers', () => {
    const index = createTopologyIndex(
      [
        hyperNode('rack-a', 1, [exactNode('worker-1'), exactNode('worker-2')]),
        hyperNode('rack-b', 1, [{ type: 'Node', selector: { regexMatch: { pattern: '^gpu-' } } }]),
        hyperNode('spine', 2, [exactHyperNode('rack-a'), exactHyperNode('rack-b')]),
      ],
      nodes
    );

    expect(resolveHyperNodeNodes('spine', index)).toEqual({
      nodeNames: ['gpu-1', 'worker-1', 'worker-2'],
      missingNodeNames: [],
      hasCycle: false,
    });
  });

  it('counts a node selected by several members or HyperNodes once', () => {
    const index = createTopologyIndex(
      [
        hyperNode('rack-a', 1, [
          exactNode('worker-1'),
          { type: 'Node', selector: { labelMatch: { matchLabels: { rack: 'a' } } } },
        ]),
        hyperNode('rack-a-copy', 1, [exactNode('worker-1')]),
        hyperNode('spine', 2, [exactHyperNode('rack-a'), exactHyperNode('rack-a-copy')]),
      ],
      nodes
    );

    expect(resolveHyperNodeNodes('spine', index).nodeNames).toEqual(['worker-1', 'worker-2']);
  });

  it('stops at a cycle and reports it', () => {
    const index = createTopologyIndex(
      [
        hyperNode('a', 2, [exactHyperNode('b'), exactNode('worker-1')]),
        hyperNode('b', 1, [exactHyperNode('a'), exactNode('worker-2')]),
      ],
      nodes
    );

    expect(resolveHyperNodeNodes('a', index)).toEqual({
      nodeNames: ['worker-1', 'worker-2'],
      missingNodeNames: [],
      hasCycle: true,
    });
  });

  it('lists exact-match names without a Node object as missing', () => {
    const index = createTopologyIndex([hyperNode('rack', 1, [exactNode('gone')])], nodes);

    expect(resolveHyperNodeNodes('rack', index)).toEqual({
      nodeNames: ['gone'],
      missingNodeNames: ['gone'],
      hasCycle: false,
    });
  });

  it('ignores HyperNode members that are not exact matches, like Volcano', () => {
    const index = createTopologyIndex(
      [
        hyperNode('rack-a', 1, [exactNode('worker-1')]),
        hyperNode('spine', 2, [
          { type: 'HyperNode', selector: { regexMatch: { pattern: 'rack-.*' } } },
        ]),
      ],
      nodes
    );

    expect(resolveHyperNodeNodes('spine', index).nodeNames).toEqual([]);
  });

  it('returns nothing for an unknown HyperNode', () => {
    expect(resolveHyperNodeNodes('nope', createTopologyIndex([], nodes)).nodeNames).toEqual([]);
  });
});

describe('sumAllocatable', () => {
  it('sums CPU, memory and every *.com/gpu resource of the nodes', () => {
    const index = createTopologyIndex(
      [],
      [
        node('a', {}, { cpu: '16', memory: '16Gi', 'nvidia.com/gpu': '4' }),
        node('b', {}, { cpu: '1500m', memory: '1024Mi', 'amd.com/gpu': '2', pods: '110' }),
        node('c', {}, { cpu: '2', memory: '0', 'example.com/gpu': '1', 'example.com/fpga': '3' }),
      ]
    );

    const summary = sumAllocatable(['a', 'b', 'c', 'a', 'missing'], index);
    expect(summary).toEqual({
      cpuCores: 19.5,
      memoryBytes: 17 * GiB,
      gpus: 7,
      gpusByResource: { 'nvidia.com/gpu': 4, 'amd.com/gpu': 2, 'example.com/gpu': 1 },
      nodeCount: 3,
    });
    expect(formatAllocatableSummary(summary)).toBe('CPU 19.5 · Mem 17Gi · GPU 7');
  });

  it('formats an empty summary', () => {
    expect(formatAllocatableSummary(sumAllocatable([], createTopologyIndex([], [])))).toBe(
      'CPU 0 · Mem 0 · GPU 0'
    );
  });

  it('recognises GPU resource names', () => {
    expect(isGpuResource('nvidia.com/gpu')).toBe(true);
    expect(isGpuResource('amd.com/gpu')).toBe(true);
    expect(isGpuResource('nvidia.com/mig-1g.5gb')).toBe(false);
    expect(isGpuResource('cpu')).toBe(false);
  });
});

describe('buildHyperNodeTree', () => {
  it('puts unclaimed HyperNodes at the root and nests member HyperNodes and Nodes', () => {
    const index = createTopologyIndex(
      [
        hyperNode('rack-a', 1, [exactNode('worker-1'), exactNode('worker-2')]),
        hyperNode('rack-b', 1, [{ type: 'Node', selector: { regexMatch: { pattern: 'gpu' } } }]),
        hyperNode('spine', 2, [exactHyperNode('rack-a'), exactHyperNode('rack-b')]),
        hyperNode('lonely', 1, [exactNode('worker-1')]),
      ],
      nodes
    );

    const tree = buildHyperNodeTree(index);
    expect(tree.map(item => item.name)).toEqual(['spine', 'lonely']);
    expect(tree[0].nodeNames).toEqual([]);
    expect(tree[0].children.map(child => [child.name, child.nodeNames])).toEqual([
      ['rack-a', ['worker-1', 'worker-2']],
      ['rack-b', ['gpu-1']],
    ]);
  });

  it('shows a member HyperNode that does not exist as a leaf without a HyperNode', () => {
    const index = createTopologyIndex([hyperNode('spine', 2, [exactHyperNode('ghost')])], nodes);

    expect(buildHyperNodeTree(index)[0].children).toEqual([
      { name: 'ghost', hyperNode: undefined, children: [], nodeNames: [], isCycle: false },
    ]);
  });

  it('falls back to the highest tier when a cycle leaves no root, and marks the cycle', () => {
    const index = createTopologyIndex(
      [
        hyperNode('a', 2, [exactHyperNode('b')]),
        hyperNode('b', 1, [exactHyperNode('a'), exactNode('worker-1')]),
      ],
      nodes
    );

    const [root] = buildHyperNodeTree(index);
    expect(root.name).toBe('a');
    expect(root.children[0].name).toBe('b');
    expect(root.children[0].nodeNames).toEqual(['worker-1']);
    expect(root.children[0].children).toEqual([
      expect.objectContaining({ name: 'a', isCycle: true, children: [] }),
    ]);
  });

  it('builds the subtree of one HyperNode', () => {
    const index = createTopologyIndex(
      [
        hyperNode('rack-a', 1, [exactNode('worker-1')]),
        hyperNode('spine', 2, [exactHyperNode('rack-a')]),
      ],
      nodes
    );

    expect(buildHyperNodeSubtree('rack-a', index)).toEqual(
      expect.objectContaining({ name: 'rack-a', nodeNames: ['worker-1'], children: [] })
    );
    expect(buildHyperNodeSubtree('nope', index)).toBeUndefined();
  });
});
