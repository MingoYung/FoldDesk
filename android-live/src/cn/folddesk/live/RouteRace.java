package cn.folddesk.live;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorCompletionService;
import java.util.concurrent.Future;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.SynchronousQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

/** Race only credential-free connection checks. Calls that mutate state never run here. */
final class RouteRace {
    interface Guard { void check() throws IOException; }
    interface Probe<T> { void test(T candidate) throws Exception; }
    private static final ThreadPoolExecutor POOL=new ThreadPoolExecutor(0,8,20,TimeUnit.SECONDS,
            new SynchronousQueue<>(),r->{
                Thread t=new Thread(r,"FoldDesk-route-check");
                t.setDaemon(true);
                return t;
            });
    private static final long STAGGER=TimeUnit.MILLISECONDS.toNanos(250);
    private static final long TICK=TimeUnit.MILLISECONDS.toNanos(75);
    private RouteRace() {}

    // Android network-bound name resolution can outlive the activity. Wait off
    // the serial bridge, retaining the OS resolver and the chosen Network.
    static <T> T bounded(java.util.concurrent.Callable<T> work, Guard guard, int timeoutMs) throws Exception {
        guard.check();
        long until=System.nanoTime()+TimeUnit.MILLISECONDS.toNanos(timeoutMs);
        Future<T> task;
        try { task=POOL.submit(work); }
        catch(RejectedExecutionException e){throw new IOException("等待上一次连接检查结束",e);}
        try {
            for(;;) {
                guard.check();
                long left=until-System.nanoTime();
                if(left<=0)throw new java.net.SocketTimeoutException("电脑地址解析超时");
                try {
                    T value=task.get(Math.min(left,TICK),TimeUnit.NANOSECONDS);
                    guard.check();
                    return value;
                } catch(java.util.concurrent.TimeoutException tick) { /* lifecycle check */ }
                catch(ExecutionException e) {
                    Throwable error=e.getCause();
                    if(error instanceof Exception)throw (Exception)error;
                    throw new IOException("无法解析连接地址",error);
                }
            }
        } finally {task.cancel(true);}
    }

    static <T> T first(List<T> order, Probe<T> probe, Guard guard, int timeoutMs) throws Exception {
        ExecutorCompletionService<T> queue=new ExecutorCompletionService<>(POOL);
        List<Future<T>> pending=new ArrayList<>();
        long deadline=System.nanoTime()+TimeUnit.MILLISECONDS.toNanos(timeoutMs);
        long next=System.nanoTime();
        int index=0;
        Exception failure=null;
        try {
            for(;;) {
                guard.check();
                long now=System.nanoTime();
                if(now-deadline>=0)break;
                if(index<order.size() && (pending.isEmpty() || now-next>=0)) {
                    T candidate=order.get(index++);
                    try {
                        pending.add(queue.submit(()->{
                            guard.check();
                            probe.test(candidate);
                            return candidate;
                        }));
                    } catch(RejectedExecutionException busy) {
                        failure=new IOException("等待上一次连接检查结束",busy);
                    }
                    next=now+STAGGER;
                }
                if(pending.isEmpty()){
                    if(index>=order.size())break;
                    continue;
                }
                long wait=Math.min(TICK,deadline-now);
                if(index<order.size())wait=Math.min(wait,next-now);
                Future<T> completed=queue.poll(Math.max(0,wait),TimeUnit.NANOSECONDS);
                if(completed==null)continue;
                pending.remove(completed);
                try {
                    T result=completed.get();
                    guard.check();
                    return result;
                } catch(ExecutionException e) {
                    Throwable cause=e.getCause();
                    if(!(cause instanceof IOException)) {
                        if(cause instanceof Exception)throw (Exception)cause;
                        throw new IOException("无法检查连接",cause);
                    }
                    failure=(IOException)cause;
                    next=System.nanoTime(); // Fast refusal need not wait for another timer.
                }
            }
            guard.check();
            if(failure!=null)throw failure;
            throw new java.net.SocketTimeoutException("连接检查超时");
        } finally {
            for(Future<T> f:pending)f.cancel(true);
        }
    }
}
