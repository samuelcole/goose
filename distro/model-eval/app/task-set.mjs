// Which tasks a run uses: the app eval's own (tasks.mjs), or the search-setup
// comparison's (search-tasks.mjs) when TASK_SET=search.
import { TASKS as APP_TASKS } from './tasks.mjs';
import { TASKS as SEARCH_TASKS } from './search-tasks.mjs';

export const TASKS = process.env.TASK_SET === 'search' ? SEARCH_TASKS : APP_TASKS;
