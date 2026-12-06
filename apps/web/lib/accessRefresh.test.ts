import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {createAccessRefreshScheduler} from './accessRefresh';

beforeEach(()=>{vi.useFakeTimers();vi.setSystemTime(0);});
afterEach(()=>vi.useRealTimers());
function harness() {
  let visible=true;
  let wake=()=>{};
  const detach=vi.fn();
  const listen=vi.fn((callback:()=>void)=>{wake=callback;return detach;});
  return {
    subscribe:createAccessRefreshScheduler({now:()=>Date.now(),visible:()=>visible,listen}),
    wake:()=>wake(),hide:()=>{visible=false;wake();},show:()=>{visible=true;wake();},listen,detach,
  };
}
it('shares listeners and coalesces repeated focus/visibility events with periodic checks',async()=>{
  const h=harness(),profile=vi.fn().mockResolvedValue(undefined),permissions=vi.fn().mockResolvedValue(undefined);
  const stopProfile=h.subscribe(profile),stopPermissions=h.subscribe(permissions);
  await vi.advanceTimersByTimeAsync(0);
  for(let i=0;i<20;i++) h.wake();
  await vi.advanceTimersByTimeAsync(59_999);
  expect(profile).toHaveBeenCalledTimes(1);expect(permissions).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  h.wake();h.wake();await vi.advanceTimersByTimeAsync(0);
  expect(profile).toHaveBeenCalledTimes(2);expect(permissions).toHaveBeenCalledTimes(2);
  expect(h.listen).toHaveBeenCalledOnce();
  stopProfile();expect(h.detach).not.toHaveBeenCalled();
  stopPermissions();expect(h.detach).toHaveBeenCalledOnce();
});
it('pauses hidden tabs and revalidates overdue access immediately on return',async()=>{
  const h=harness(),check=vi.fn().mockResolvedValue(undefined),stop=h.subscribe(check);
  await vi.advanceTimersByTimeAsync(0);h.hide();
  await vi.advanceTimersByTimeAsync(600_000);
  expect(check).toHaveBeenCalledOnce();
  h.show();h.wake();await vi.advanceTimersByTimeAsync(0);
  expect(check).toHaveBeenCalledTimes(2);stop();
});
it('does not start requests for a tab that was already hidden at subscription',async()=>{
  const h=harness();h.hide();
  const check=vi.fn().mockResolvedValue(undefined),stop=h.subscribe(check);
  await vi.advanceTimersByTimeAsync(120_000);expect(check).not.toHaveBeenCalled();
  h.show();await vi.advanceTimersByTimeAsync(0);expect(check).toHaveBeenCalledOnce();stop();
});
it('does not overlap slow requests or permission retry chains',async()=>{
  const h=harness();let complete!:()=>void;
  const check=vi.fn().mockImplementationOnce(()=>new Promise<void>(resolve=>{complete=resolve;})).mockResolvedValue(undefined);
  const stop=h.subscribe(check);await vi.advanceTimersByTimeAsync(180_000);
  h.wake();h.wake();expect(check).toHaveBeenCalledOnce();
  complete();await vi.advanceTimersByTimeAsync(0);
  expect(check).toHaveBeenCalledTimes(2);stop();
});
it('a failed profile check does not stop permission checks or cause focus retry storms',async()=>{
  const h=harness(),profile=vi.fn().mockRejectedValue(new Error('offline')),permissions=vi.fn().mockResolvedValue(undefined);
  const stopProfile=h.subscribe(profile),stopPermissions=h.subscribe(permissions);
  await vi.advanceTimersByTimeAsync(0);h.wake();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(profile).toHaveBeenCalledTimes(2);expect(permissions).toHaveBeenCalledTimes(2);
  stopProfile();stopPermissions();
});
it('removing a subscriber cancels queued work and does not block a new account check',async()=>{
  const h=harness(),old=vi.fn(),next=vi.fn().mockResolvedValue(undefined);
  h.subscribe(old)();
  const stop=h.subscribe(next);await vi.advanceTimersByTimeAsync(0);
  expect(old).not.toHaveBeenCalled();expect(next).toHaveBeenCalledOnce();stop();
  await vi.advanceTimersByTimeAsync(180_000);expect(next).toHaveBeenCalledOnce();
});
