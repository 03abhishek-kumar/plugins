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
  NameValueTable,
  ResourceListView,
  SectionBox,
} from '@kinvolk/headlamp-plugin/lib/CommonComponents';
import { Typography } from '@mui/material';
import { VolcanoHyperNode } from '../../resources/hypernode';
import { VolcanoTopologyInstallCheck } from '../common/CommonComponents';
import HyperNodeTopologyTree from './HyperNodeTopologyTree';
import {
  buildHyperNodeTree,
  formatAllocatableSummary,
  resolveHyperNodeNodes,
  sumAllocatable,
} from './topology';
import { useHyperNodeTopology } from './useHyperNodeTopology';

/**
 * Renders the Volcano HyperNodes list page.
 *
 * @returns HyperNodes resource list view.
 */
export default function HyperNodeList() {
  const { clusters, getIndex, nodesError } = useHyperNodeTopology();

  const getAllocatable = (hyperNode: VolcanoHyperNode) => {
    const index = nodesError ? undefined : getIndex(hyperNode.cluster);
    if (!index) {
      return '-';
    }

    const { nodeNames } = resolveHyperNodeNodes(hyperNode.getName(), index);
    return formatAllocatableSummary(sumAllocatable(nodeNames, index));
  };

  return (
    <VolcanoTopologyInstallCheck>
      <SectionBox title="Topology">
        {nodesError ? (
          <NameValueTable
            rows={[
              {
                name: 'Info',
                value: 'Nodes could not be listed, so the topology tree is not available.',
              },
            ]}
          />
        ) : (
          clusters.map(cluster => {
            const index = getIndex(cluster);
            const items = index ? buildHyperNodeTree(index) : [];
            if (!index || !items.length) {
              return null;
            }

            return (
              <div key={cluster}>
                {clusters.length > 1 && (
                  <Typography variant="subtitle2" mt={1}>
                    {cluster}
                  </Typography>
                )}
                <HyperNodeTopologyTree items={items} index={index} cluster={cluster || undefined} />
              </div>
            );
          })
        )}
      </SectionBox>
      <ResourceListView
        title="Volcano HyperNodes"
        resourceClass={VolcanoHyperNode}
        columns={[
          'name',
          {
            id: 'tier',
            label: 'Tier',
            getValue: (hyperNode: VolcanoHyperNode) => hyperNode.tier,
          },
          {
            id: 'tierName',
            label: 'Tier Name',
            getValue: (hyperNode: VolcanoHyperNode) => hyperNode.tierName || '-',
          },
          {
            id: 'nodeCount',
            label: 'Node Count',
            getValue: (hyperNode: VolcanoHyperNode) => hyperNode.nodeCount,
          },
          {
            id: 'allocatable',
            label: 'Allocatable',
            getValue: getAllocatable,
            // The table caches getValue per row until the HyperNodes change, which would keep
            // the value from before Nodes loaded, so the cell renders it again.
            render: getAllocatable,
          },
          'age',
        ]}
      />
    </VolcanoTopologyInstallCheck>
  );
}
