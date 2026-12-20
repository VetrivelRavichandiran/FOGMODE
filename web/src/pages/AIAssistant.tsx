import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { api } from '../lib/api';
import { PageHeader, Card, Spinner, Icon } from '../components/ui';
import { ErrorNotice } from '../components/ui';

interface Msg { role: 'user' | 'assistant'; content: string }

export default function AIAssistantPage() {
  const [input, setInput] = useState('');
  const [messages, setMessages] = useState<Msg[]>([]);
  const mutation = useMutation({
    mutationFn: (msgs: Msg[]) => api<{ reply: string; provider: string; model: string }>('/ai/chat', { method: 'POST', body: { messages: msgs } }),
    onSuccess: (data) => {
      setMessages((m) => [...m, { role: 'assistant', content: data.reply }]);
    },
  });

  const send = () => {
    const text = input.trim();
    if (!text) return;
    const next = [...messages, { role: 'user' as const, content: text }];
    setMessages(next);
    setInput('');
    mutation.mutate(next);
  };

  return (
    <div className="space-y-6">
      <PageHeader kicker="AI assistant" title="FOG MODE AI" subtitle="Ask about trains, connections, weather, and station transfers. Powered by your configured AI providers." />
      <Card className="p-5">
        <div className="space-y-4 max-h-[60vh] overflow-y-auto">
          {messages.length === 0 && <p className="text-sm text-slate-400">Start a conversation. Try: "What is the weather in Bhopal?" or "Find trains from BPL to NDLS on 2026-12-22".</p>}
          {messages.map((m, i) => (
            <div key={i} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
              <div className={`max-w-[80%] rounded-2xl px-4 py-2 text-sm ${m.role === 'user' ? 'bg-electric-400/20 text-white' : 'bg-white/[0.05] text-slate-100'}`}>
                {m.content}
              </div>
            </div>
          ))}
          {mutation.isPending && <div className="flex justify-start"><div className="rounded-2xl bg-white/[0.05] px-4 py-2"><Spinner className="h-4 w-4" /></div></div>}
        </div>
        {mutation.isError && <ErrorNotice message={(mutation.error as Error).message} />}
        <div className="mt-4 flex gap-2">
          <input value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && send()} className="flex-1 rounded-xl border border-white/10 bg-white/[0.04] px-4 py-2 text-sm text-white outline-none focus:border-electric-400/40" placeholder="Ask FOG MODE AI..." />
          <button onClick={send} disabled={mutation.isPending} className="btn-primary"><Icon name="arrow" className="h-4 w-4" /></button>
        </div>
      </Card>
    </div>
  );
}