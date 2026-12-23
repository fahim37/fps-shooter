import RigViewer from "./RigViewerLoader";
import { rigQuery } from "@/game/client/dev/rigQuery";

// Dev tool: weapon-holding rigs. /dev/rig?pitch=0&speed=0&reload=-1  or  /dev/rig?fpp=1&weapon=ar&ads=0
// &shot=s / &draw=s hold the pump or bolt cycle / weapon draw that many seconds in. &fire=rpm keeps shooting (FPP), to watch the kick.
// &inspect=s, &swing=n and &heavy=1 scrub a blade's clips; &sprint=0..1 the run.
// &solo=1 shows only the male rig holding &weapon (TPP), &move=rad turns its movement off the aim.
// &optic=iron|red-dot|2x... picks the sight (FPP). &raise=up|down draws the quick-scope move, &ads being the raise progress.
// Add &orbit=1&cam=x,y,z[&target=x,y,z] to view the first-person arms from outside, &fov=n for the FPP camera.
export default async function RigPage(props: PageProps<"/dev/rig">) {
  const q = await props.searchParams;
  return <RigViewer {...rigQuery((key) => { const v = q[key]; return typeof v === "string" ? v : undefined; })} />;
}
