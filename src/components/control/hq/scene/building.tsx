"use client";

import type { ThreeEvent } from "@react-three/fiber";
import { AGENTS, BRAND_SIGN, deskSpots, DESKS, FLOOR_IDS, FLOOR_Y, FLOORS, floorAt, FURNITURE, GLASS_WALLS, LAMPS, RAILS, ROOMS, SEATS, SIGNS, SLAB_THICKNESS, STAIRS, type FloorId, type FurnitureDef, type RoomId } from "../config";
import { GEOMETRY } from "./materials";
import { Beam, Bench, Box, Brand, Chair, CoffeeTable, Desk, GlassWall, MeetingTable, Partition, Pendant, Plant, Rail, Reception, RoundTable, Sign, Slab, Sofa, Stair, Stool, Tree, useLook, WallScreen, Whiteboard } from "./primitives";

/**
 * The building drawn from the config, floor by floor: each floor's slabs,
 * walls, glass, rails, furniture, signs and lamps, and an invisible plane per
 * room that the pointer hovers and clicks. Floors above `topFloor` are hidden.
 */

/** The height of one storey's walls. */
const STOREY = 3.4;

function Furniture({ item }: { item: FurnitureDef }) {
  const y = FLOOR_Y[item.floor];
  switch (item.kind) {
    case "sofa":
      return <Sofa position={item.position} yaw={item.yaw} y={y} length={item.length} />;
    case "coffeeTable":
      return <CoffeeTable position={item.position} size={item.size} y={y} />;
    case "roundTable":
      return <RoundTable position={item.position} radius={item.radius} y={y} />;
    case "highTable":
      return <RoundTable position={item.position} radius={item.radius} y={y} height={1.05} />;
    case "meetingTable":
      return <MeetingTable position={item.position} size={item.size} y={y} />;
    case "stool":
      return <Stool position={item.position} y={y} />;
    case "bench":
      return <Bench position={item.position} yaw={item.yaw} y={y} length={item.length} />;
    case "reception":
      return <Reception position={item.position} yaw={item.yaw} y={y} />;
    case "plant":
      return <Plant position={item.position} y={y} size={item.size} />;
    case "tree":
      return <Tree position={item.position} y={y} />;
    case "pendant":
      return <Pendant position={item.position} y={y} height={item.height} drop={item.drop} />;
    case "beam":
      return <Beam from={item.from} to={item.to} y={y} height={item.height} />;
    case "whiteboard":
      return <Whiteboard position={item.position} yaw={item.yaw} y={y} width={item.width} wall={item.wall} seed={Math.round(item.position[0])} />;
    case "screen":
      return <WallScreen position={item.position} yaw={item.yaw} size={item.size} seed={item.position[0]} />;
    case "partition":
      return <Partition from={item.from} to={item.to} y={y} height={item.height} />;
  }
}

/** The charcoal back and left walls of one storey. */
function Walls({ floor }: { floor: FloorId }) {
  const { materials } = useLook();
  const y = FLOOR_Y[floor];
  const height = floor === 2 ? 10.2 - y : STOREY;
  return (
    <>
      <Box position={[0, y + height / 2, -8.15]} size={[24.6, height, 0.3]} material={materials.wall} cast={false} />
      <Box position={[-12.15, y + height / 2, 0]} size={[0.3, height, 16]} material={materials.wall} cast={false} />
    </>
  );
}

export interface BuildingProps {
  topFloor: FloorId;
  /** Desks whose screen is lit now. */
  litDesks: ReadonlySet<string>;
  hoveredRoom: RoomId | null;
  onRoomHover: (room: RoomId | null, event?: ThreeEvent<PointerEvent>) => void;
  onRoomSelect: (room: RoomId) => void;
}

export function Building({ topFloor, litDesks, hoveredRoom, onRoomHover, onRoomSelect }: BuildingProps) {
  const { materials, colors } = useLook();
  // A slab or a room plane on a hidden floor must not catch the pointer: R3F raycasts hidden objects too.
  const shown = (floor: FloorId) => floor <= topFloor;
  const block = (floor: FloorId) => (event: ThreeEvent<PointerEvent>) => {
    if (!shown(floor)) return;
    event.stopPropagation();
    onRoomHover(null);
  };

  return (
    <>
      {FLOOR_IDS.map((floor) => (
        <group key={floor} visible={shown(floor)}>
          <group onPointerMove={block(floor)}>
            {FLOORS[floor].slabs.map((slab, index) => (
              <Slab key={index} x={slab.x} z={slab.z} y={FLOOR_Y[floor]} thickness={floor === 0 ? 0.3 : SLAB_THICKNESS} />
            ))}
          </group>
          <Walls floor={floor} />
          {GLASS_WALLS.filter((wall) => wall.floor === floor).map((wall, index) => (
            <GlassWall key={index} from={wall.from} to={wall.to} y={FLOOR_Y[floor]} height={floor === 0 ? 3.0 : 2.9} />
          ))}
          {RAILS.filter((rail) => rail.floor === floor).map((rail, index) => (
            <Rail key={index} from={rail.from} to={rail.to} y={FLOOR_Y[floor]} strip={floor > 0} />
          ))}
          {STAIRS.filter((stair) => floorAt(stair.from[1]) === floor).map((stair) => (
            <Stair key={stair.id} stair={stair} />
          ))}
          {FURNITURE.filter((item) => item.floor === floor).map((item, index) => (
            <Furniture key={index} item={item} />
          ))}
          {DESKS.filter((desk) => desk.floor === floor).map((desk) => (
            <group key={desk.id}>
              <Desk position={desk.position} yaw={desk.yaw} y={FLOOR_Y[floor]} monitors={desk.monitors} wide={desk.wide} lit={litDesks.has(desk.id)} identity={desk.owner ? AGENTS[desk.owner].shirt : undefined} />
              <Chair position={deskSpots(desk).chair} yaw={desk.yaw} y={FLOOR_Y[floor]} />
            </group>
          ))}
          {SEATS.filter((seat) => seat.chair && seat.floor === floor).map((seat) => (
            <Chair key={seat.id} position={seat.position} yaw={seat.yaw} y={FLOOR_Y[floor]} />
          ))}
          {SIGNS.filter((sign) => floorAt(sign.position[1] - 1.2) === floor).map((sign) => (
            <Sign key={sign.text} {...sign} />
          ))}
          {floor === 2 ? <Brand {...BRAND_SIGN} /> : null}
          {LAMPS.filter((lamp) => floorAt(lamp[1] - 2) === floor).map((lamp, index) => (
            <pointLight key={index} position={lamp} intensity={6} distance={9} decay={1.6} color={colors.light} />
          ))}
          {ROOMS.filter((room) => room.floor === floor).map((room) => {
            const [x0, x1] = room.rect.x;
            const [z0, z1] = room.rect.z;
            return (
              <mesh
                key={room.id}
                geometry={GEOMETRY.plane}
                material={hoveredRoom === room.id ? materials.roomHover : materials.pick}
                position={[(x0 + x1) / 2, FLOOR_Y[floor] + 0.015, (z0 + z1) / 2]}
                rotation={[-Math.PI / 2, 0, 0]}
                scale={[x1 - x0, z1 - z0, 1]}
                onPointerMove={(event) => {
                  if (!shown(floor)) return;
                  event.stopPropagation();
                  onRoomHover(room.id, event);
                }}
                onPointerOut={() => onRoomHover(null)}
                onClick={(event) => {
                  if (!shown(floor)) return;
                  event.stopPropagation();
                  onRoomSelect(room.id);
                }}
              />
            );
          })}
        </group>
      ))}
    </>
  );
}

