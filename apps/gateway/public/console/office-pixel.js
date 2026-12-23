let resources;

// The room is a view of real Office work, not a terminal or a model client.
export function projectOfficeActors({ solo, runState, responding, steps }) {
  const fixtureTeam = !solo && Boolean(runState);
  const awaiting = runState === 'awaiting_approval';
  const actors = [
    {
      id: 1,
      palette: 0,
      seat: 'f-1773354879805-px9b',
      active: responding,
      awaiting: !solo && awaiting,
    },
  ];
  if (Array.isArray(steps) && steps.length > 0) {
    actors[0].active =
      responding ||
      steps.some((step) => step.role === 'leader' && step.status === 'working');
    for (const [index, role] of ['writer', 'reviewer'].entries()) {
      const assigned = steps.filter((step) => step.role === role);
      if (assigned.length > 0)
        actors.push({
          id: index + 2,
          palette: index + 2,
          seat: index === 0 ? 'f-1773354877474-kt9s' : 'f-1773354880309-yphd',
          active: assigned.some((step) => step.status === 'working'),
          awaiting: false,
        });
    }
    return actors;
  }
  if (fixtureTeam) {
    actors.push(
      {
        id: 2,
        palette: 2,
        seat: 'f-1773354877474-kt9s',
        active: runState === 'drafting',
        awaiting: false,
      },
      {
        id: 3,
        palette: 3,
        seat: 'f-1773354880309-yphd',
        active: runState === 'reviewing',
        awaiting: false,
      },
    );
  }
  return actors;
}

async function loadResources() {
  if (!resources) {
    resources = Promise.all([
      import('./pixel-agents/engine.js'),
      fetch(new URL('./pixel-agents/assets.json', import.meta.url)).then(
        (response) => {
          if (!response.ok) throw new Error('Pixel Agents assets unavailable');
          return response.json();
        },
      ),
    ])
      .then(([engine, assets]) => {
        if (engine.pixelAgentsRevision !== assets.revision)
          throw new Error('Mismatched Pixel Agents assets');
        engine.setFloorSprites(assets.floors);
        engine.setWallSprites(assets.walls);
        engine.setCarpetSprites(assets.carpets);
        engine.setCharacterTemplates(
          assets.characters,
          (palette, _repeat, blink) => (blink ? assets.blink[palette] : null),
        );
        if (!engine.buildDynamicCatalog(assets.furniture))
          throw new Error('Pixel Agents furniture data is incomplete');
        return { engine, layout: assets.layout };
      })
      .catch((error) => {
        resources = undefined;
        throw error;
      });
  }
  return resources;
}

function frameOffice(layout, size, voidTile) {
  let firstCol = layout.cols;
  let firstRow = layout.rows;
  let lastCol = -1;
  let lastRow = -1;
  for (const [index, tile] of layout.tiles.entries()) {
    if (tile === voidTile) continue;
    const col = index % layout.cols;
    const row = Math.floor(index / layout.cols);
    firstCol = Math.min(firstCol, col);
    firstRow = Math.min(firstRow, row);
    lastCol = Math.max(lastCol, col);
    lastRow = Math.max(lastRow, row);
  }
  if (lastRow < firstRow) throw new Error('The default office has no floor');
  const width = (lastCol - firstCol + 2) * size;
  const height = (lastRow - firstRow + 3) * size;
  // The upstream renderer centers the full map. Move its camera to the
  // occupied rectangle, leaving headroom for walls and approval bubbles.
  return {
    width,
    height,
    panX:
      size / 2 - firstCol * size - Math.floor((width - layout.cols * size) / 2),
    panY:
      size - firstRow * size - Math.floor((height - layout.rows * size) / 2),
  };
}

/** Use the original Pixel Agents scene, sprites, state machine and game loop. */
export async function mountPixelOffice(
  canvas,
  { onTick, projectActors = projectOfficeActors, visibilityThreshold = 0 } = {},
) {
  const { engine, layout } = await loadResources();
  if (!canvas.isConnected) return undefined;
  const zoom = 1;
  const frame = frameOffice(
    layout,
    engine.TILE_SIZE * zoom,
    engine.TileType.VOID,
  );
  canvas.width = frame.width;
  canvas.height = frame.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas is unavailable');

  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const rooms = new Map();
  let current;
  let visible = false;
  let paused = false;
  let loop;

  function draw(context) {
    if (!current) return;
    const office = current.office;
    const characters = office.getCharacters();
    const origin = engine.renderFrame(context, {
      canvasWidth: canvas.width,
      canvasHeight: canvas.height,
      zoom,
      panX: frame.panX,
      panY: frame.panY,
      layout: office.layout,
      tileMap: office.tileMap,
      characters,
      furniture: office.furniture,
    });
    for (const character of characters) {
      const type = character.bubbleType;
      if (type !== 'permission' && type !== 'waiting') continue;
      const sprite = engine.getCachedSprite(
        engine.speechBubbleSprite(type),
        zoom,
      );
      context.drawImage(
        sprite,
        Math.round(origin.offsetX + character.x * zoom - sprite.width / 2),
        Math.round(origin.offsetY + (character.y - 24) * zoom - sprite.height),
      );
    }
  }

  function syncLoop() {
    if (
      !visible ||
      paused ||
      motion.matches ||
      document.hidden ||
      !canvas.isConnected
    ) {
      loop?.stop();
      loop = undefined;
      if (visible) draw(ctx);
    } else if (!loop) {
      loop = engine.startGameLoop(canvas, {
        update(delta) {
          if (!canvas.isConnected) dispose();
          else {
            current?.office.update(delta);
            onTick?.(delta);
          }
        },
        render: draw,
      });
    }
  }

  const visibility = new IntersectionObserver(
    ([entry]) => {
      visible =
        Boolean(entry?.isIntersecting) &&
        entry.intersectionRatio >= visibilityThreshold;
      syncLoop();
    },
    { threshold: visibilityThreshold },
  );

  function dispose() {
    loop?.stop();
    loop = undefined;
    visibility.disconnect();
    motion.removeEventListener('change', syncLoop);
    document.removeEventListener('visibilitychange', syncLoop);
    window.removeEventListener('pagehide', onPageHide);
  }

  function onPageHide(event) {
    if (!event.persisted) dispose();
  }

  motion.addEventListener('change', syncLoop);
  document.addEventListener('visibilitychange', syncLoop);
  window.addEventListener('pagehide', onPageHide);
  visibility.observe(canvas);

  return {
    setPaused(value) {
      paused = value;
      syncLoop();
    },
    update(activity) {
      const actors = projectActors(activity);
      const roster = actors.map((actor) => actor.id).join(':');
      current = rooms.get(roster);
      if (!current) {
        const office = new engine.OfficeState(layout);
        for (const actor of actors) {
          office.addAgent(actor.id, actor.palette, 0, actor.seat, true);
          if (!actor.active) office.restAgent(actor.id);
        }
        current = { office, previous: new Map() };
        rooms.set(roster, current);
      }
      for (const actor of actors) {
        const previous = current.previous.get(actor.id);
        if (!previous || previous.active !== actor.active) {
          current.office.setAgentActive(actor.id, actor.active);
          if (previous?.active && !actor.active && !actor.awaiting)
            current.office.showWaitingBubble(actor.id);
        }
        if (actor.awaiting && !previous?.awaiting)
          current.office.showPermissionBubble(actor.id);
        else if (!actor.awaiting && previous?.awaiting)
          current.office.clearPermissionBubble(actor.id);
        current.previous.set(actor.id, actor);
      }
      canvas.dataset.pixelAgents = engine.pixelAgentsRevision;
      canvas.dataset.actors = String(actors.length);
      draw(ctx);
      syncLoop();
    },
    dispose,
  };
}
