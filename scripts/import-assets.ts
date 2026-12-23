// Converts the raw CC0 packs in assets-raw/ into web-ready files in public/models
// plus metadata in game/shared/generated. Usage: npm run assets [-- village weapons ...]
import { ready } from "./assets/common";
import { KITS, importKit } from "./assets/kits";
import { importWeapons } from "./assets/weapons";
import { importStm } from "./assets/stm";
import { importBadger } from "./assets/badger";
import { importPeacemaker } from "./assets/peacemaker";
import { importKalamit } from "./assets/kalamit";
import { importMelee } from "./assets/blades";
import { importSoldier } from "./assets/soldier";
import { importViewArms } from "./assets/viewarms";
import { importCharacters } from "./assets/characters";
import { importIndustrial } from "./assets/industrial";
import { importOutpost } from "./assets/outpost";
import { importDesert } from "./assets/desert";
import { importArena } from "./assets/arena";
import { importBlockade } from "./assets/blockade";
import { importStreet } from "./assets/street";

const STAGES: Record<string, () => Promise<void>> = {
  village: () => importKit(KITS.village),
  nature: () => importKit(KITS.nature),
  props: () => importKit(KITS.props),
  city: () => importKit(KITS.city),
  industrial: importIndustrial,
  outpost: importOutpost,
  desert: importDesert,
  arena: importArena,
  blockade: importBlockade,
  street: importStreet,
  weapons: importWeapons,
  stm: importStm,
  badger: importBadger,
  peacemaker: importPeacemaker,
  kalamit: importKalamit,
  soldier: importSoldier,
  characters: importCharacters,
};

/** Stages that need more than assets-raw, so only run when named. */
const NAMED_ONLY: Record<string, () => Promise<void>> = { viewarms: importViewArms, melee: importMelee };

async function main() {
  await ready();
  const wanted = process.argv.slice(2);
  if (NAMED_ONLY[wanted[0]]) return NAMED_ONLY[wanted[0]]();
  for (const [name, run] of Object.entries(STAGES)) {
    if (wanted.length && !wanted.includes(name)) continue;
    const t = Date.now();
    await run();
    console.log(`  done in ${((Date.now() - t) / 1000).toFixed(1)}s`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
