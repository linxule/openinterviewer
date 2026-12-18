import type { Persona } from '../types';
import { asksToStop } from './asksToStop';
import { declines } from './declines';
import { leaveAlone } from './leaveAlone';
import { ownTerm } from './ownTerm';
import { passingMention } from './passingMention';
import { salienceDecoy } from './salienceDecoy';
import { vagueFirst } from './vagueFirst';

export const PERSONAS: readonly Persona[] = [vagueFirst, ownTerm, passingMention, declines, asksToStop, leaveAlone, salienceDecoy];
