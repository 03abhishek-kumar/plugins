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

import { K8s } from '@kinvolk/headlamp-plugin/lib';
import { useMemo } from 'react';
import { VolcanoHyperNode } from '../../resources/hypernode';
import {
  createTopologyIndex,
  type TopologyIndex,
  toTopologyHyperNode,
  toTopologyNode,
} from './topology';

/** Topology data of the HyperNode pages, indexed per cluster. */
export interface HyperNodeTopologyData {
  /** Clusters with topology data, sorted. */
  clusters: string[];
  /** Returns the topology index of a cluster, or `undefined` while Nodes are not available. */
  getIndex: (cluster?: string) => TopologyIndex | undefined;
  /** Error from listing Nodes, for example when RBAC forbids it. */
  nodesError: unknown;
}

/**
 * Lists HyperNodes and Nodes and indexes them per cluster, so every HyperNode is resolved
 * against the Nodes of its own cluster when several clusters are selected.
 *
 * @param cluster Cluster to list from, as on the details page. Omit for the selected clusters.
 * @returns Per-cluster topology indexes and the Node list error, if any.
 */
export function useHyperNodeTopology(cluster?: string): HyperNodeTopologyData {
  const [hyperNodes] = VolcanoHyperNode.useList({ cluster });
  const [nodes, nodesError] = K8s.ResourceClasses.Node.useList({ cluster });

  const indexes = useMemo(() => {
    const byCluster = new Map<string, TopologyIndex>();
    if (!hyperNodes || !nodes) {
      return byCluster;
    }

    const clusters = new Set([...hyperNodes, ...nodes].map(item => item.cluster ?? ''));
    for (const name of clusters) {
      byCluster.set(
        name,
        createTopologyIndex(
          hyperNodes
            .filter(item => (item.cluster ?? '') === name)
            .map(item => toTopologyHyperNode(item.jsonData)),
          nodes
            .filter(item => (item.cluster ?? '') === name)
            .map(item => toTopologyNode(item.jsonData))
        )
      );
    }

    return byCluster;
  }, [hyperNodes, nodes]);

  return {
    clusters: [...indexes.keys()].sort(),
    getIndex: (itemCluster?: string) => indexes.get(itemCluster ?? ''),
    nodesError,
  };
}
