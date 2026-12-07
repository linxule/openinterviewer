import type { DemoScript } from '../script';
import { READING_LISTS } from './readingLists';
import { TEACHERS } from './teachers';

/** The studies a visitor can pick, in the order the chooser shows them. */
export const DEMO_SCRIPTS: readonly DemoScript[] = [TEACHERS, READING_LISTS];
