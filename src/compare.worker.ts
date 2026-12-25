import { type CompareRequest, compareTunings } from './engine/compare';

self.onmessage = (e: MessageEvent<CompareRequest>) => {
  self.postMessage(compareTunings(e.data));
};
