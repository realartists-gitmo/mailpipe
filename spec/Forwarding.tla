---------------------------- MODULE Forwarding ----------------------------
(* Model of src/forwarding.ts `run`: read the list, apply the pure transition,
   write the list back. Slash commands for different addresses arrive
   concurrently. With Atomic = TRUE (the implementation: the `forwarding`
   Durable Object runs one RPC at a time) read and write are one step. *)
CONSTANTS Addrs,    \* one /forward command per address
          Atomic
VARIABLES kv, local, pc, acked
vars == <<kv, local, pc, acked>>

Init == kv = {} /\ local = [a \in Addrs |-> {}] /\ pc = [a \in Addrs |-> "read"] /\ acked = {}

Put(a, base) == /\ kv' = IF a \in base THEN kv ELSE base \cup {a}   \* unchanged lists are not written
                /\ acked' = acked \cup {a}
                /\ pc' = [pc EXCEPT ![a] = "done"]

Exec(a) == Atomic /\ pc[a] = "read" /\ Put(a, kv) /\ UNCHANGED local

Read(a) == /\ ~Atomic /\ pc[a] = "read" /\ local' = [local EXCEPT ![a] = kv]
           /\ pc' = [pc EXCEPT ![a] = "write"] /\ UNCHANGED <<kv, acked>>
Write(a) == pc[a] = "write" /\ Put(a, local[a]) /\ UNCHANGED local

Next == \E a \in Addrs : Exec(a) \/ Read(a) \/ Write(a)
Spec == Init /\ [][Next]_vars

\* No acknowledged /forward is lost.
AckedPersisted == acked \subseteq kv
=============================================================================
