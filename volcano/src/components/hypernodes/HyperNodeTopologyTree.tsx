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

import { Icon } from '@iconify/react';
import { Link } from '@kinvolk/headlamp-plugin/lib/CommonComponents';
import { Box, Typography } from '@mui/material';
import { volcanoRouteNames } from '../../utils/volcanoRoutes';
import { NODE_ROUTE_NAME } from './members';
import {
  formatAllocatableSummary,
  type HyperNodeTreeItem,
  resolveHyperNodeNodes,
  sumAllocatable,
  type TopologyIndex,
} from './topology';

interface TreeProps {
  index: TopologyIndex;
  /** Cluster the links open in. */
  cluster?: string;
}

/**
 * Describes a HyperNode in the tree: tier, tier name and allocatable resources.
 */
function getHyperNodeDetails(item: HyperNodeTreeItem, index: TopologyIndex) {
  if (item.isCycle) {
    return 'cycle, not expanded';
  }
  if (!item.hyperNode) {
    return 'HyperNode not found';
  }

  const { nodeNames } = resolveHyperNodeNodes(item.name, index);
  const tier = item.hyperNode.tierName
    ? `tier ${item.hyperNode.tier} · ${item.hyperNode.tierName}`
    : `tier ${item.hyperNode.tier}`;
  return `${tier} · ${formatAllocatableSummary(sumAllocatable(nodeNames, index))}`;
}

/**
 * Renders one tree row with an icon, a name and secondary details.
 */
function TreeRow({
  icon,
  name,
  details,
}: {
  icon: string;
  name: React.ReactNode;
  details?: string;
}) {
  return (
    <Box display="flex" alignItems="center" gap={1} py={0.25}>
      <Icon icon={icon} width={18} />
      <Typography variant="body2" component="span">
        {name}
      </Typography>
      {details && (
        <Typography variant="body2" component="span" color="text.secondary">
          {details}
        </Typography>
      )}
    </Box>
  );
}

/**
 * Renders a HyperNode, then its member HyperNodes and Nodes indented below it.
 */
function HyperNodeTreeBranch({ item, index, cluster }: TreeProps & { item: HyperNodeTreeItem }) {
  return (
    <Box>
      <TreeRow
        icon="mdi:lan"
        name={
          item.hyperNode && !item.isCycle ? (
            <Link
              routeName={volcanoRouteNames.hyperNodeDetail}
              params={{ name: item.name }}
              activeCluster={cluster}
            >
              {item.name}
            </Link>
          ) : (
            item.name
          )
        }
        details={getHyperNodeDetails(item, index)}
      />
      {(item.children.length > 0 || item.nodeNames.length > 0) && (
        <Box ml={1} pl={2} borderLeft={1} borderColor="divider">
          {item.children.map(child => (
            <HyperNodeTreeBranch
              key={`hypernode-${child.name}`}
              item={child}
              index={index}
              cluster={cluster}
            />
          ))}
          {item.nodeNames.map(node => (
            <TreeRow
              key={`node-${node}`}
              icon="mdi:server"
              name={
                index.nodes.has(node) ? (
                  <Link routeName={NODE_ROUTE_NAME} params={{ name: node }} activeCluster={cluster}>
                    {node}
                  </Link>
                ) : (
                  node
                )
              }
              details={index.nodes.has(node) ? 'Node' : 'Node not found'}
            />
          ))}
        </Box>
      )}
    </Box>
  );
}

/**
 * Renders HyperNode topology trees: each HyperNode with its tier, tier name and allocatable
 * resources, and its member HyperNodes and Nodes indented below it.
 *
 * @param props Trees to render, the topology index of their cluster, and that cluster.
 * @returns Indented topology tree.
 */
export default function HyperNodeTopologyTree({
  items,
  index,
  cluster,
}: TreeProps & { items: HyperNodeTreeItem[] }) {
  return (
    <Box>
      {items.map(item => (
        <HyperNodeTreeBranch key={item.name} item={item} index={index} cluster={cluster} />
      ))}
    </Box>
  );
}
