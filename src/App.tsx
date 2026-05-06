/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { useEffect, useState, useRef } from 'react';
import { io, Socket } from 'socket.io-client';
import { v4 as uuidv4 } from 'uuid';
import { Check, CheckCheck, Clock, User, Send, Server, SignalHigh, WifiOff } from 'lucide-react';
import clsx from 'clsx';
import { twMerge } from 'tailwind-merge';

function cn(...inputs: (string | undefined | null | false)[]) {
  return twMerge(clsx(inputs));
}

type MessageStatus = 'sent' | 'delivered' | 'read';

interface ChatMessage {
  id: string;
  senderId: string;
  receiverId: string;
  content: string;
  status: MessageStatus | 'pending';
  timestamp: string;
}

export default function App() {
  const [socket, setSocket] = useState<Socket | null>(null);
  const [userId, setUserId] = useState('');
  const [targetId, setTargetId] = useState('');
  
  const [isConnected, setIsConnected] = useState(false);
  const [isRegistered, setIsRegistered] = useState(false);
  const [targetOnline, setTargetOnline] = useState(false);
  const [targetTyping, setTargetTyping] = useState(false);
  
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [inputText, setInputText] = useState('');
  
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const typingTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const isTypingRef = useRef(false);

  // Initialize Socket Connection based on registration
  useEffect(() => {
    if (!isRegistered || !userId) return;

    // Connect and pass the userId in auth configuration
    const newSocket = io(window.location.origin, {
      transports: ['websocket'],
      reconnectionAttempts: 10,
      auth: {
        userId: userId,
      }
    });
    
    setSocket(newSocket);
    
    newSocket.on('connect', () => setIsConnected(true));
    newSocket.on('disconnect', () => {
      setIsConnected(false);
      setIsRegistered(false);
    });

    return () => {
      newSocket.close();
    };
  }, [isRegistered, userId]);

  // Socket Core Handlers
  useEffect(() => {
    if (!socket || !isRegistered) return;

    const onReceiveMessage = (msg: ChatMessage) => {
      setMessages((prev) => {
        if (prev.some(m => m.id === msg.id)) return prev;
        return [...prev, msg].sort((a,b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
      });

      // Issue automated delivery ACK explicitly mimicking OS-layer intercepts
      socket.emit('message_delivered', {
        messageId: msg.id,
        senderId: msg.senderId
      });

      // Simulate the user instantly 'reading' the message after 2 seconds
      setTimeout(() => {
        socket.emit('message_read', {
          messageId: msg.id,
          senderId: msg.senderId
        });
      }, 2000);
    };

    const onStatusUpdate = (update: { id: string; status: MessageStatus }) => {
      setMessages((prev) => prev.map(m => m.id === update.id ? { ...m, status: update.status } : m));
    };

    const onPresenceChange = (update: { userId: string; status: 'online' | 'offline' }) => {
      if (update.userId === targetId) {
        setTargetOnline(update.status === 'online');
      }
    };

    const onTypingStart = (data: { userId: string }) => {
      if (data.userId === targetId) setTargetTyping(true);
    };

    const onTypingStop = (data: { userId: string }) => {
      if (data.userId === targetId) setTargetTyping(false);
    };

    socket.on('receive_message', onReceiveMessage);
    socket.on('message_status_update', onStatusUpdate);
    socket.on('presence_change', onPresenceChange);
    socket.on('user_typing_start', onTypingStart);
    socket.on('user_typing_stop', onTypingStop);

    return () => {
      socket.off('receive_message', onReceiveMessage);
      socket.off('message_status_update', onStatusUpdate);
      socket.off('presence_change', onPresenceChange);
      socket.off('user_typing_start', onTypingStart);
      socket.off('user_typing_stop', onTypingStop);
    };
  }, [socket, isRegistered, targetId]);

  // Request History and Presence when Target Changes
  useEffect(() => {
    setTargetTyping(false);
    if (!socket || !isRegistered || !targetId) return;
    
    socket.emit('get_online_users', (users: string[]) => {
      setTargetOnline(users.includes(targetId));
    });

    socket.emit('get_history', targetId, (history: ChatMessage[]) => {
      setMessages(history);
    });
  }, [targetId, socket, isRegistered]);

  // Auto-Scroll chat
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const handleRegister = (e: React.FormEvent) => {
    e.preventDefault();
    if (!userId.trim()) return;
    setIsRegistered(true);
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setInputText(e.target.value);
    
    if (!socket || !targetId) return;

    if (!isTypingRef.current) {
      isTypingRef.current = true;
      socket.emit('typing_start', targetId);
    }

    if (typingTimeoutRef.current) {
      clearTimeout(typingTimeoutRef.current);
    }

    typingTimeoutRef.current = setTimeout(() => {
      isTypingRef.current = false;
      socket.emit('typing_stop', targetId);
    }, 1500);
  };

  const handleSendMessage = (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputText.trim() || !targetId.trim() || !socket) return;

    const msg: ChatMessage = {
      id: uuidv4(),
      senderId: userId,
      receiverId: targetId,
      content: inputText.trim(),
      status: 'pending',
      timestamp: new Date().toISOString()
    };

    // Optimistically patch UI
    setMessages((prev) => [...prev, msg]);
    setInputText('');
    
    // Clear typing timeout and stop typing explicitly
    if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
    if (isTypingRef.current) {
      isTypingRef.current = false;
      socket.emit('typing_stop', targetId);
    }
    
    // Dispatch network request providing retry bounds via ack semantics
    socket.emit('send_message', msg, (ack: { status: MessageStatus, id: string }) => {
      setMessages((prev) => prev.map(m => m.id === ack.id ? { ...m, status: ack.status } : m));
    });
  };

  // Views
  if (!isRegistered) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-[#0F1117] p-4 text-slate-300">
        <div className="max-w-md w-full bg-[#161B22] border border-slate-800 p-8 rounded shadow-xl space-y-6">
          <div className="text-center space-y-2">
            <h1 className="text-3xl font-bold tracking-tight text-white uppercase">System Connect</h1>
            <p className="text-[10px] text-slate-500 uppercase tracking-widest font-medium">Authenticate session to provision cluster access.</p>
          </div>
          
          <form onSubmit={handleRegister} className="space-y-4">
            <div className="space-y-2">
              <label className="text-[10px] text-slate-500 font-bold uppercase tracking-widest block mb-1">Client Identity (User ID)</label>
              <input
                type="text"
                placeholder="e.g. user_7249"
                value={userId}
                onChange={(e) => setUserId(e.target.value)}
                className="w-full px-4 py-3 rounded bg-[#0B0E14] border border-slate-800 text-white font-mono focus:outline-none focus:ring-1 focus:ring-blue-500 transition-all placeholder:text-slate-600"
                autoFocus
                required
              />
            </div>
            <button
              type="submit"
              disabled={!userId.trim()}
              className="w-full bg-blue-600 hover:bg-blue-700 text-white text-sm font-bold uppercase tracking-wider py-3 rounded transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
            >
              <SignalHigh className="w-4 h-4" />
              Provision Client
            </button>
          </form>
          
          <div className="pt-4 border-t border-slate-800 flex items-center justify-center gap-2 text-[10px] text-slate-500 font-mono tracking-wider">
            <Server className="w-3.5 h-3.5" />
            <span>INFRASTRUCTURE_STATUS: RUNNING</span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-screen max-w-4xl mx-auto bg-[#0F1117] text-slate-300 overflow-hidden sm:border-x sm:border-slate-800 font-sans">
      {/* Header */}
      <header className="h-16 bg-[#161B22] border-b border-slate-800 p-4 flex items-center justify-between shrink-0 z-10 px-6">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 bg-blue-600 rounded flex items-center justify-center">
            <User className="w-5 h-5 text-white" />
          </div>
          <div>
            <h1 className="text-sm font-bold text-white tracking-tight uppercase">{userId} <span className="text-slate-500 font-normal ml-1">MASTER_NODE</span></h1>
            <div className="flex items-center gap-1.5 text-[10px] text-emerald-400 uppercase tracking-widest font-medium">
              <span className="relative flex h-2 w-2"><span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span><span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span></span>
              WS_ACTIVE
            </div>
          </div>
        </div>
        
        <div className="flex bg-[#0B0E14] rounded overflow-hidden border border-slate-800 focus-within:ring-1 focus-within:ring-blue-500 transition-all">
          <input
            type="text"
            placeholder="TARGET USER ID"
            value={targetId}
            onChange={(e) => setTargetId(e.target.value)}
            className="bg-transparent text-white font-mono px-4 py-2 text-xs w-40 sm:w-64 focus:outline-none placeholder:text-slate-600"
          />
        </div>
      </header>

      {/* Target Presence Bar */}
      {targetId && (
        <div className="bg-[#161B22] px-6 py-2 border-b border-slate-800 flex items-center justify-between text-[10px] font-mono tracking-widest transition-all">
          <div className="flex gap-2 items-center">
            <span className="text-blue-400">TARGET:</span>
            <span className="text-white">{targetId}</span>
          </div>
          {targetOnline ? (
            <span className="flex items-center gap-1.5 text-emerald-400">
              <div className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"/>
              ONLINE
            </span>
          ) : (
            <span className="text-slate-500 italic">OFFLINE (QUEUEING_ENABLED)</span>
          )}
        </div>
      )}

      {/* Chat Canvas */}
      <div className="flex-1 overflow-y-auto p-6 space-y-4 bg-[#0F1117] font-mono text-[11px] leading-relaxed">
        {!targetId ? (
          <div className="h-full flex items-center justify-center flex-col gap-4 text-slate-500 uppercase tracking-widest text-[10px]">
            <Server className="w-12 h-12 opacity-20" />
            <p>Input Target User ID to establish peer projection.</p>
          </div>
        ) : messages.length === 0 ? (
          <div className="h-full flex items-center justify-center text-slate-500 italic uppercase tracking-widest text-[10px]">
            No active segment found. Start transmitting.
          </div>
        ) : (
          messages.map((msg) => {
            const isSelf = msg.senderId === userId;
            return (
              <div
                key={msg.id}
                className={cn(
                  "flex flex-col max-w-[80%] sm:max-w-[70%]",
                  isSelf ? "ml-auto items-end" : "mr-auto items-start"
                )}
              >
                <div
                  className={cn(
                    "px-4 py-2.5 rounded font-sans text-sm break-words whitespace-pre-wrap shadow-sm",
                    isSelf 
                      ? "bg-blue-600 text-white border border-blue-600" 
                      : "bg-[#161B22] border border-slate-800 text-slate-300"
                  )}
                >
                  {msg.content}
                </div>
                
                <div className={cn(
                  "flex items-center gap-2 mt-1.5 shrink-0 px-1 font-mono text-[10px] uppercase tracking-wider",
                  isSelf ? "text-slate-400" : "text-slate-500"
                )}>
                  {new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                  {isSelf && (
                    <span className="flex items-center justify-center">
                      {msg.status === 'pending' && <Clock className="w-3 h-3 text-slate-500" />}
                      {msg.status === 'sent' && <Check className="w-3 h-3 text-slate-400" />}
                      {msg.status === 'delivered' && <CheckCheck className="w-3 h-3 text-slate-400" />}
                      {msg.status === 'read' && <CheckCheck className="w-3 h-3 text-blue-500" />}
                    </span>
                  )}
                </div>
              </div>
            );
          })
        )}
        <div ref={messagesEndRef} />
        {targetTyping && (
          <div className="flex items-center gap-2 text-slate-500 max-w-[80%] mr-auto italic tracking-wider text-[10px] mt-2">
            <span className="flex gap-1">
              <span className="w-1.5 h-1.5 bg-slate-500 rounded-full animate-bounce" style={{ animationDelay: '0ms' }} />
              <span className="w-1.5 h-1.5 bg-slate-500 rounded-full animate-bounce" style={{ animationDelay: '150ms' }} />
              <span className="w-1.5 h-1.5 bg-slate-500 rounded-full animate-bounce" style={{ animationDelay: '300ms' }} />
            </span>
            <span>Target is transmitting...</span>
          </div>
        )}
      </div>

      {/* Input Composer */}
      <div className="p-4 bg-[#161B22] border-t border-slate-800 flex-shrink-0">
        <form onSubmit={handleSendMessage} className="flex gap-3 max-w-4xl mx-auto">
          <input
            type="text"
            value={inputText}
            onChange={handleInputChange}
            disabled={!targetId}
            placeholder={targetId ? "Type payload..." : "Awaiting Target ID..."}
            className="flex-1 px-4 py-3 bg-[#0B0E14] border border-slate-800 text-white font-sans text-sm focus:border-blue-500 focus:ring-1 focus:ring-blue-500 rounded transition-all disabled:opacity-50 outline-none placeholder:text-slate-600"
          />
          <button
            type="submit"
            disabled={!targetId || !inputText.trim()}
            className="bg-blue-600 hover:bg-blue-700 text-white rounded px-5 flex items-center justify-center transition-colors shadow-sm disabled:opacity-50 disabled:shadow-none"
          >
            <Send className="w-4 h-4 ml-1" />
          </button>
        </form>
      </div>
    </div>
  );
}
