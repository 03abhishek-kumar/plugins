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

import {
  DateLabel,
  DetailsGrid,
  Link,
  NameValueTable,
  SectionBox,
  SimpleTable,
} from '@kinvolk/headlamp-plugin/lib/CommonComponents';
import { useParams } from 'react-router-dom';
import { HyperNodeMember, VolcanoHyperNode } from '../../resources/hypernode';
import { VolcanoTopologyInstallCheck } from '../common/CommonComponents';
import HyperNodeTopologyTree from './HyperNodeTopologyTree';
import { getHyperNodeMemberDisplay, NODE_ROUTE_NAME } from './members';
import {
  buildHyperNodeSubtree,
  formatCpuCores,
  formatMemory,
  resolveHyperNodeNodes,
  sumAllocatable,
  type TopologyIndex,
} from './topology';
import { type HyperNodeTopologyData, useHyperNodeTopology } from './useHyperNodeTopology';

/**
 * Builds the Members section for a HyperNode.
 *
 * @param hyperNode HyperNode shown in the details page.
 * @returns Section descriptor used by `DetailsGrid`.
 */
function getMembersSection(hyperNode: VolcanoHyperNode) {
  return {
    id: 'members',
    section: (
      <SectionBox title="Members">
        <SimpleTable
          data={hyperNode.members}
          emptyMessage="This HyperNode has no members."
          columns={[
            {
              label: 'Type',
              getter: (member: HyperNodeMember) => getHyperNodeMemberDisplay(member).type,
            },
            {
              label: 'Selector',
              getter: (member: HyperNodeMember) => getHyperNodeMemberDisplay(member).selectorKind,
            },
            {
              label: 'Value',
              getter: (member: HyperNodeMember) => {
                const { value, link } = getHyperNodeMemberDisplay(member);
                return link ? (
                  <Link
                    routeName={link.routeName}
                    params={link.params}
                    activeCluster={hyperNode.cluster}
                  >
                    {value}
                  </Link>
                ) : (
                  value
                );
              },
            },
          ]}
          showPagination={false}
        />
      </SectionBox>
    ),
  };
}

/**
 * Builds the Conditions section for a HyperNode.
 *
 * @param hyperNode HyperNode shown in the details page.
 * @returns Section descriptor used by `DetailsGrid`.
 */
function getConditionsSection(hyperNode: VolcanoHyperNode) {
  const conditions = hyperNode.status?.conditions ?? [];

  return {
    id: 'conditions',
    section: (
      <SectionBox title="Conditions">
        {conditions.length ? (
          conditions.map((condition, index) => (
            <NameValueTable
              key={`${condition.type}-${index}`}
              rows={[
                { name: 'Type', value: condition.type || '-' },
                { name: 'Status', value: condition.status || '-' },
                { name: 'Reason', value: condition.reason || '-' },
                { name: 'Message', value: condition.message || '-' },
                {
                  name: 'Last Transition',
                  value: condition.lastTransitionTime ? (
                    <DateLabel date={condition.lastTransitionTime} />
                  ) : (
                    '-'
                  ),
                },
              ]}
            />
          ))
        ) : (
          <NameValueTable rows={[{ name: 'Info', value: 'No conditions reported by Volcano.' }]} />
        )}
      </SectionBox>
    ),
  };
}

/**
 * Builds the Allocatable section for a HyperNode: the allocatable CPU, memory and GPUs summed
 * over every Node it covers, including the Nodes of its member HyperNodes.
 *
 * @param hyperNode HyperNode shown in the details page.
 * @param topology Topology data of the page.
 * @returns Section descriptor used by `DetailsGrid`.
 */
function getAllocatableSection(hyperNode: VolcanoHyperNode, topology: HyperNodeTopologyData) {
  const index: TopologyIndex | undefined = topology.nodesError
    ? undefined
    : topology.getIndex(hyperNode.cluster);

  if (!index) {
    return {
      id: 'allocatable',
      section: (
        <SectionBox title="Allocatable">
          <NameValueTable
            rows={[
              {
                name: 'Info',
                value: topology.nodesError
                  ? 'Nodes could not be listed, so allocatable resources are not available.'
                  : 'Loading Nodes…',
              },
            ]}
          />
        </SectionBox>
      ),
    };
  }

  const { nodeNames, missingNodeNames, hasCycle } = resolveHyperNodeNodes(
    hyperNode.getName(),
    index
  );
  const summary = sumAllocatable(nodeNames, index);
  const gpuBreakdown = Object.entries(summary.gpusByResource)
    .map(([resource, count]) => `${resource}: ${count}`)
    .join(', ');
  const foundNodeNames = nodeNames.filter(node => !missingNodeNames.includes(node));

  return {
    id: 'allocatable',
    section: (
      <SectionBox title="Allocatable">
        <NameValueTable
          rows={[
            { name: 'CPU', value: formatCpuCores(summary.cpuCores) },
            { name: 'Memory', value: formatMemory(summary.memoryBytes) },
            {
              name: 'GPU',
              value: gpuBreakdown ? `${summary.gpus} (${gpuBreakdown})` : summary.gpus,
            },
            {
              name: 'Nodes Covered',
              value: (
                <>
                  {nodeNames.length}
                  {foundNodeNames.length > 0 && ': '}
                  {foundNodeNames.map((node, position) => (
                    <span key={node}>
                      {position > 0 && ', '}
                      <Link
                        routeName={NODE_ROUTE_NAME}
                        params={{ name: node }}
                        activeCluster={hyperNode.cluster}
                      >
                        {node}
                      </Link>
                    </span>
                  ))}
                  {missingNodeNames.length > 0 && ` (not found: ${missingNodeNames.join(', ')})`}
                </>
              ),
            },
            ...(hasCycle
              ? [
                  {
                    name: 'Warning',
                    value:
                      'A HyperNode member points back to one of its ancestors. The cycle was skipped.',
                  },
                ]
              : []),
          ]}
        />
      </SectionBox>
    ),
  };
}

/**
 * Builds the Topology section for a HyperNode: its member HyperNodes and Nodes as a tree.
 *
 * @param hyperNode HyperNode shown in the details page.
 * @param topology Topology data of the page.
 * @returns Section descriptor, or `null` while Nodes are not available.
 */
function getTopologySection(hyperNode: VolcanoHyperNode, topology: HyperNodeTopologyData) {
  const index = topology.nodesError ? undefined : topology.getIndex(hyperNode.cluster);
  const subtree = index && buildHyperNodeSubtree(hyperNode.getName(), index);
  if (!index || !subtree) {
    return null;
  }

  return {
    id: 'topology',
    section: (
      <SectionBox title="Topology">
        <HyperNodeTopologyTree items={[subtree]} index={index} cluster={hyperNode.cluster} />
      </SectionBox>
    ),
  };
}

/**
 * Renders the Volcano HyperNode details page.
 *
 * @returns HyperNode details view with members, conditions and events.
 */
export default function HyperNodeDetail(props: { name?: string; cluster?: string }) {
  const params = useParams<{ name: string }>();
  const { name = params.name, cluster } = props;
  const topology = useHyperNodeTopology(cluster);

  return (
    <VolcanoTopologyInstallCheck>
      <DetailsGrid
        resourceType={VolcanoHyperNode}
        name={name}
        cluster={cluster}
        withEvents
        extraInfo={(hyperNode: VolcanoHyperNode) =>
          hyperNode && [
            { name: 'Tier', value: hyperNode.tier },
            { name: 'Tier Name', value: hyperNode.tierName || '-' },
            { name: 'Node Count', value: hyperNode.nodeCount },
          ]
        }
        extraSections={(hyperNode: VolcanoHyperNode) =>
          hyperNode
            ? [
                getAllocatableSection(hyperNode, topology),
                getTopologySection(hyperNode, topology),
                getMembersSection(hyperNode),
                getConditionsSection(hyperNode),
              ].filter(Boolean)
            : []
        }
      />
    </VolcanoTopologyInstallCheck>
  );
}
