import { toHub } from '../_hub.js';
export const onRequest = (context) => toHub(context);
