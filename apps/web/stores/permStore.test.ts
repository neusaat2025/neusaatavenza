import {beforeEach,expect,it} from 'vitest';
import {usePermStore} from './permStore';
beforeEach(()=>usePermStore.getState().clear());
it('preserves subscriptions when background permission checks return the same access',()=>{
  usePermStore.getState().setPermissions({doctors:'full',dcr:'read'});
  const before=usePermStore.getState();
  usePermStore.getState().setPermissions({dcr:'read',doctors:'full'});
  expect(usePermStore.getState()).toBe(before);
});
it('immediately publishes permission revocation and workspace/AI changes',()=>{
  usePermStore.getState().setPermissions({doctors:'full'},'standard',true);
  const before=usePermStore.getState().can;
  usePermStore.getState().setPermissions({doctors:'none'},'warehouse',false);
  const current=usePermStore.getState();
  expect(current.can).not.toBe(before);expect(current.can('doctors')).toBe(false);
  expect(current.workspace).toBe('warehouse');expect(current.canAi()).toBe(false);
});
it('does not treat the first successful empty permission response as still loading',()=>{
  usePermStore.getState().setPermissions({});
  expect(usePermStore.getState().loaded).toBe(true);
});
