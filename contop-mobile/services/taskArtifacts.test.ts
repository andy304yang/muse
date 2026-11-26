import { receiveArtifact } from './taskArtifacts';
const base = { artifact_id: 'test-file', name: '报价.txt', size: 6, total: 2, task_id: 'task-one' };
test('assembles out of order and tolerates repeated chunks', () => {
  expect(receiveArtifact({ ...base, index: 1, data: 'ZGVm' })).toBeNull();
  expect(receiveArtifact({ ...base, index: 1, data: 'ZGVm' })).toBeNull();
  expect(receiveArtifact({ ...base, index: 0, data: 'YWJj' })).toEqual({ id: 'test-file', name: '报价.txt', size: 6, base64: 'YWJjZGVm', taskId: 'task-one' });
});
test('rejects unsafe filenames, oversized data and invalid lengths', () => {
  expect(receiveArtifact({ ...base, name: '../secret', index: 0, data: 'YWJj' })).toBeNull();
  expect(receiveArtifact({ ...base, size: 2000000, index: 0, data: '' })).toBeNull();
  expect(receiveArtifact({ ...base, artifact_id: 'wrong-size', total: 1, index: 0, data: 'YWJj' })).toBeNull();
});
