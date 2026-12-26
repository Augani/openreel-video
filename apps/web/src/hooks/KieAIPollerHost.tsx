import { useKieAIPoller } from "./useKieAIPoller";

/** Loaded only while the open project has pending generation receipts. */
export default function KieAIPollerHost(): null {
  useKieAIPoller();
  return null;
}
