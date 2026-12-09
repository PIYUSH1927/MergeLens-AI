import React, { useMemo } from "react";
import { Background, Controls, MarkerType, ReactFlow } from "@xyflow/react";
import "@xyflow/react/dist/style.css";

export default function DependencyGraph({ repositories, relationships }) {
  const { nodes, edges } = useMemo(() => {
    const names = repositories.map(repo => repo.fullName);
    const columns = Math.min(4, Math.max(1, Math.ceil(Math.sqrt(names.length))));
    const nodes = names.map((name, index) => ({
      id: name,
      data: { label: name },
      position: { x: (index % columns) * 270, y: Math.floor(index / columns) * 130 },
      style: { background: "#202a29", color: "#edf1f3", borderColor: "#4c645a", width: 220 },
    }));
    const pairs = new Map();
    for (const { producer, consumer } of relationships) {
      if (names.includes(producer) && names.includes(consumer)) {
        const id = producer + " → " + consumer;
        const existing = pairs.get(id) || { id, source: producer, target: consumer, count: 0 };
        existing.count++;
        pairs.set(id, existing);
      }
    }
    const edges = [...pairs.values()].map(({ count, ...edge }) => ({
      ...edge, label: count > 1 ? String(count) : undefined,
      markerEnd: { type: MarkerType.ArrowClosed, color: "#8de4c0" },
      style: { stroke: "#8de4c0" },
    }));
    return { nodes, edges };
  }, [repositories, relationships]);
  return <div className="mergelens-flow" aria-label="Interactive repository dependency graph">
    <ReactFlow nodes={nodes} edges={edges} className="dark" fitView nodesDraggable={false}>
      <Background gap={20} />
      <Controls showInteractive={false} />
    </ReactFlow>
  </div>;
}
