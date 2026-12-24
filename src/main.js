import { createServer } from './http.js';
import { openStore } from './store.js';

const store = await openStore(process.env.STOCKD_DIR ?? './data');
const server = createServer(store);
server.listen(Number(process.env.PORT ?? 8080), () => console.log(`stockd слушает порт ${server.address().port}`));
