import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  assertFails,
  initializeTestEnvironment,
} from '@firebase/rules-unit-testing';

const PROTECTED_DOCS = ['photos/photo1', 'people/person1', 'faces/face1'];

async function testEnv() {
  return initializeTestEnvironment({
    projectId: 'demo-project',
    firestore: {
      rules: readFileSync('firestore.rules', 'utf8'),
      host: '127.0.0.1',
      port: 8081,
    },
  });
}

test('an anonymous browser client cannot read the photo catalog', async (t) => {
  const env = await testEnv();
  t.after(() => env.cleanup());

  const db = env.unauthenticatedContext().firestore();
  for (const path of PROTECTED_DOCS) {
    await assertFails(db.doc(path).get());
  }
});

test('a signed-in browser client cannot read the photo catalog either', async (t) => {
  const env = await testEnv();
  t.after(() => env.cleanup());

  const db = env.authenticatedContext('someone').firestore();
  for (const path of PROTECTED_DOCS) {
    await assertFails(db.doc(path).get());
  }
});

test('no browser client can write the photo catalog', async (t) => {
  const env = await testEnv();
  t.after(() => env.cleanup());

  const anonymous = env.unauthenticatedContext().firestore();
  const signedIn = env.authenticatedContext('someone').firestore();
  for (const path of PROTECTED_DOCS) {
    await assertFails(anonymous.doc(path).set({ tampered: true }));
    await assertFails(signedIn.doc(path).set({ tampered: true }));
  }
});
