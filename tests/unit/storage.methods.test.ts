import { expect, expectTypeOf, it } from 'vitest';
import { ACTIONS } from '@/lib/people/actions';
import {
  METHODS, METHOD_ACTIONS, METHOD_WRITES, RESEARCHER_RPC_METHODS, researcherOperation,
  type MethodName, type ResearcherMethod, type ResearcherRpcMethod,
} from '@/lib/storage/methods';

it('projects every method onto its retry, authorization and browser RPC contracts', () => {
  expectTypeOf<keyof typeof METHODS>().toEqualTypeOf<MethodName>();
  const entries = Object.entries(METHODS);
  expect(Object.keys(METHOD_WRITES).sort()).toEqual(entries.map(([name]) => name).sort());
  for (const [name, method] of entries) {
    expect(METHOD_WRITES[name as MethodName]).toBe(method.writes);
    expect(Object.hasOwn(METHOD_ACTIONS, name)).toBe(method.audience === 'researcher');
    expect(Object.hasOwn(RESEARCHER_RPC_METHODS, name)).toBe(method.audience === 'researcher' && method.rpcExposed);
    if (method.audience !== 'researcher') continue;
    expect(ACTIONS).toContain(method.action);
    expect(METHOD_ACTIONS[name as ResearcherMethod]).toBe(method.action);
    expect('budgetOp' in method).toBe(method.inject === 'budget');
    expect(researcherOperation(name as ResearcherMethod)).toBe(
      method.inject === 'budget' ? 'researcher-ai' : method.writes ? 'researcher-mutation' : 'read',
    );
    if (method.rpcExposed) expect(RESEARCHER_RPC_METHODS[name as ResearcherRpcMethod]).toBe(method.inject);
  }
  expect(entries.filter(([, m]) => m.audience === 'researcher' && !m.rpcExposed).map(([name]) => name).sort())
    .toEqual(['putStudyStimulus', 'readExportInterviews', 'readExportStudy', 'readStudyStimulus']);
});
