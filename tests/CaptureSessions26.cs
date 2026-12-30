using System;
using System.Threading;
public static class TestCaptures {
    class Simulated : Audio.Control {
        public int state;
        public void State(out int s){s=state;}
    }
    static int Main(){
        using(var watch=new CaptureSessions()){
            var previous=new Simulated();
            for(int i=0;i<5000;i++){
                var current=new Simulated();
                watch.OnSessionCreated(current);
                if(watch.AnyActive())return 1;
                current.state=1;
                if(!watch.AnyActive())return 2;
                previous.state=2;
                if(!watch.AnyActive())return 3;
                current.state=0;
                if(watch.AnyActive())return 4;
                previous=current;
            }
            previous.state=1;
            if(!watch.AnyActive())return 5;
            previous.state=2;
            if(watch.AnyActive())return 6;
        }
        Console.WriteLine("PASS 5000 Windows session creations, starts, stops, replacements and reuse (simulated controls)");
        return 0;
    }
}
