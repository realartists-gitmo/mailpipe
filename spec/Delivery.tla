---------------------------- MODULE Delivery ----------------------------
(* Model of src/delivery.ts running in a channel's Durable Object (src/mailpipe.ts).
   Emails 1..N form one conversation: email k replies to k-1 and its References
   list every earlier email. Emails reach the DO in that order (a reply can't be
   written before its parent arrived). A thread is identified by the email whose
   post opened it. Discord calls and the legacy KV lookup may fail, aborting that
   delivery; DO storage writes are local and atomic. *)
EXTENDS Naturals, FiniteSets

CONSTANTS N,        \* emails in the conversation
          Lock      \* TRUE = the DO's FIFO lock serializes deliveries (the implementation)
Emails == 1..N
None == 0
Term == {"Done", "Failed"}

VARIABLES pc,       \* per-email machine state
          tid,      \* thread an email is being delivered into / opened
          threads,  \* threads that exist in Discord
          map,      \* DO storage thread:<channel>:<msgId>  (email -> thread)
          follow    \* DO storage follow:<thread>
vars == <<pc, tid, threads, map, follow>>

TypeOK == /\ pc \in [Emails -> {"Resolving", "Replying", "Posting", "Threading", "Linking"} \cup Term]
          /\ tid \in [Emails -> Emails \cup {None}]
          /\ threads \subseteq Emails
          /\ map \in [Emails -> Emails \cup {None}]
          /\ follow \subseteq Emails

Init == /\ pc = [e \in Emails |-> "Resolving"]
        /\ tid = [e \in Emails |-> None]
        /\ threads = {} /\ map = [e \in Emails |-> None] /\ follow = {}

Go(e, s) == pc' = [pc EXCEPT ![e] = s]
Fail(e) == Go(e, "Failed") /\ UNCHANGED <<tid, threads, map, follow>>
Max(S) == CHOOSE m \in S : \A k \in S : k <= m

\* Holding the lock from Resolving to a terminal state = every earlier email finished.
Turn(e) == ~Lock \/ \A k \in Emails : k < e => pc[k] \in Term

\* Newest mapped References entry wins.
Resolve(e) == /\ pc[e] = "Resolving" /\ Turn(e)
              /\ LET mapped == {k \in Emails : k < e /\ map[k] # None} IN
                 \/ /\ mapped # {} /\ Go(e, "Replying")
                    /\ tid' = [tid EXCEPT ![e] = map[Max(mapped)]]
                    /\ UNCHANGED <<threads, map, follow>>
                 \/ mapped = {} /\ Go(e, "Posting") /\ UNCHANGED <<tid, threads, map, follow>>
                 \/ Fail(e)

Reply(e) == /\ pc[e] = "Replying"
            /\ \/ Go(e, "Done") /\ map' = [map EXCEPT ![e] = tid[e]]
                  /\ UNCHANGED <<tid, threads, follow>>
               \/ Fail(e)

\* Second branch: email without a Message-ID gets no thread.
Post(e) == /\ pc[e] = "Posting"
           /\ \/ Go(e, "Threading") /\ UNCHANGED <<tid, threads, map, follow>>
              \/ Go(e, "Done") /\ UNCHANGED <<tid, threads, map, follow>>
              \/ Fail(e)

\* Discord may create the thread yet fail to answer: the thread exists, unlinked.
Thread(e) == /\ pc[e] = "Threading"
             /\ \/ Go(e, "Linking") /\ threads' = threads \cup {e}
                   /\ tid' = [tid EXCEPT ![e] = e] /\ UNCHANGED <<map, follow>>
                \/ Go(e, "Failed") /\ threads' = threads \cup {e} /\ UNCHANGED <<tid, map, follow>>
                \/ Fail(e)

\* Link + follow are local DO writes; the reaction's failures are ignored.
Link(e) == /\ pc[e] = "Linking"
           /\ Go(e, "Done") /\ map' = [map EXCEPT ![e] = tid[e]] /\ follow' = follow \cup {tid[e]}
           /\ UNCHANGED <<tid, threads>>

Step(e) == Resolve(e) \/ Reply(e) \/ Post(e) \/ Thread(e) \/ Link(e)
Finished == (\A e \in Emails : pc[e] \in Term) /\ UNCHANGED vars
Next == Finished \/ \E e \in Emails : Step(e)
Spec == Init /\ [][Next]_vars /\ \A e \in Emails : WF_vars(Step(e))

\* Storage never points at a thread that was not created.
MapValid == \A e \in Emails : map[e] # None => map[e] \in threads
FollowValid == follow \subseteq threads
\* A delivered email lives in exactly the thread storage says it does.
DoneMapped == \A e \in Emails : pc[e] = "Done" => map[e] = tid[e] \/ tid[e] = None
\* The race fix: a conversation is linked to at most one thread.
OneThread == Cardinality({map[e] : e \in Emails} \ {None}) <= 1
\* Every delivery terminates.
Terminates == <>[](\A e \in Emails : pc[e] \in Term)
=============================================================================
