// A reply that carries a person's id carries that person: one query, for
// exactly the ids the reply names.
import { describe, expect, it } from 'vitest';
import { runInDurableObject } from 'cloudflare:test';
import { peopleByIds } from '../../cloudflare/workspace/names';
import { workspaceStub } from './helpers';

describe('peopleByIds', () => {
  it('returns each named person once and nobody else', async () => {
    await runInDurableObject(workspaceStub(), (_instance, state) => {
      const sql = state.storage.sql;
      const add = (id: string, email: string, name: string | null, owner: number) => sql.exec(
        'INSERT INTO people (id, email, name, installation_owner, created_at) VALUES (?, ?, ?, ?, 1)', id, email, name, owner,
      );
      add('p-ana', 'ana@uni.example', 'Ana Silva', 1);
      add('p-ben', 'ben@uni.example', null, 0);
      add('p-cy', 'cy@uni.example', 'Cy', 0);

      expect(peopleByIds({ sql }, ['p-ben', 'p-ana', 'p-ana', 'p-gone'])).toEqual([
        { id: 'p-ana', email: 'ana@uni.example', name: 'Ana Silva', installationOwner: true },
        { id: 'p-ben', email: 'ben@uni.example', name: null, installationOwner: false },
      ]);
      expect(peopleByIds({ sql }, [])).toEqual([]);
    });
  });
});
