import { parentPort, workerData } from 'node:worker_threads';
import { buildKnowledge, contentUrl, fetchContent, filesFrom } from '@harness/knowledge';

const { file, commit } = workerData as { file: string; commit: string };
const say = (text: string) => parentPort!.postMessage(text);

say('Getting the game content from GitHub');
const files = await fetchContent(contentUrl(commit), (megabytes) =>
  say(`Getting the game content from GitHub: ${Math.round(megabytes)} MB`),
);
say('Building from the game content');
buildKnowledge(filesFrom(files), file, commit);
