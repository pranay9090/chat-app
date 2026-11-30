import { useState, useRef, useEffect, useCallback } from 'react';

const MIME_CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/ogg;codecs=opus',
];

const MAX_RECORD_SECONDS = 300;

// Reduce arbitrary level history into 40 normalized bars (8..100)
const buildWaveform = (allLevels) => {
  if (!allLevels || allLevels.length === 0) {
    return Array(40).fill(8);
  }
  const buckets = [];
  for (let i = 0; i < 40; i += 1) {
    const startIdx = Math.floor((i * allLevels.length) / 40);
    const endIdx = Math.max(startIdx + 1, Math.floor(((i + 1) * allLevels.length) / 40));
    let maxVal = 0;
    for (let j = startIdx; j < endIdx; j += 1) {
      if (allLevels[j] > maxVal) maxVal = allLevels[j];
    }
    buckets.push(maxVal);
  }
  const peak = Math.max(...buckets);
  if (peak <= 0) {
    return Array(40).fill(8);
  }
  return buckets.map((val) => Math.max(8, Math.round((val / peak) * 100)));
};

// Hook that wraps MediaRecorder, mic level metering, and max duration handling
export const useVoiceRecorder = (onAutoStop) => {
  const [isRecording, setIsRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [levels, setLevels] = useState([]);

  const recorderRef = useRef(null);
  const streamRef = useRef(null);
  const audioCtxRef = useRef(null);
  const levelTimerRef = useRef(null);
  const secondTimerRef = useRef(null);
  const chunksRef = useRef([]);
  const allLevelsRef = useRef([]);
  const startedAtRef = useRef(0);
  const mimeTypeRef = useRef('audio/webm');
  const stopPromiseRef = useRef(null);
  const autoStoppingRef = useRef(false);
  const onAutoStopRef = useRef(onAutoStop);

  useEffect(() => {
    onAutoStopRef.current = onAutoStop;
  }, [onAutoStop]);

  // Stop timers, audio context, and microphone tracks
  const cleanup = useCallback(() => {
    if (levelTimerRef.current) {
      clearInterval(levelTimerRef.current);
      levelTimerRef.current = null;
    }
    if (secondTimerRef.current) {
      clearInterval(secondTimerRef.current);
      secondTimerRef.current = null;
    }
    if (audioCtxRef.current) {
      const ctx = audioCtxRef.current;
      audioCtxRef.current = null;
      if (ctx.state !== 'closed') {
        ctx.close().catch(() => {});
      }
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    recorderRef.current = null;
    setIsRecording(false);
    setSeconds(0);
    setLevels([]);
  }, []);

  // Cancel and discard current recording
  const cancel = useCallback(() => {
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      recorder.onstop = null;
      try {
        recorder.stop();
      } catch {
        // Ignore already stopped recorder errors
      }
    }
    chunksRef.current = [];
    allLevelsRef.current = [];
    stopPromiseRef.current = null;
    autoStoppingRef.current = false;
    cleanup();
  }, [cleanup]);

  // Stop recording and resolve { blob, mimeType, duration, waveform } or null if too short
  const stop = useCallback(() => {
    if (stopPromiseRef.current) return stopPromiseRef.current;

    const recorder = recorderRef.current;
    if (!recorder) return Promise.resolve(null);

    const elapsedSeconds = (Date.now() - startedAtRef.current) / 1000;
    const capturedLevels = [...allLevelsRef.current];
    const mimeType = recorder.mimeType || mimeTypeRef.current;

    const promise = new Promise((resolve) => {
      const finalize = () => {
        const blob = new Blob(chunksRef.current, { type: mimeType });
        chunksRef.current = [];
        allLevelsRef.current = [];
        stopPromiseRef.current = null;
        autoStoppingRef.current = false;
        cleanup();

        if (elapsedSeconds < 1) {
          resolve(null);
          return;
        }

        resolve({
          blob,
          mimeType,
          duration: Math.min(MAX_RECORD_SECONDS, Math.max(1, Math.round(elapsedSeconds))),
          waveform: buildWaveform(capturedLevels),
        });
      };

      if (recorder.state === 'inactive') {
        finalize();
        return;
      }

      recorder.onstop = finalize;
      try {
        recorder.stop();
      } catch {
        finalize();
      }
    });

    stopPromiseRef.current = promise;
    return promise;
  }, [cleanup]);

  // Request microphone permission and start recording with live level meter
  const start = useCallback(async () => {
    if (typeof MediaRecorder === 'undefined') {
      alert('Voice messages are not supported in this browser');
      return false;
    }

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      if (err?.name === 'NotAllowedError') {
        alert('Microphone access is blocked. Allow it in the browser settings.');
      } else if (err?.name === 'NotFoundError') {
        alert('No microphone found');
      } else {
        alert('Could not start recording');
      }
      return false;
    }

    const supportedMime =
      MIME_CANDIDATES.find(
        (type) => typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(type)
      ) || '';

    let recorder;
    try {
      recorder = supportedMime
        ? new MediaRecorder(stream, { mimeType: supportedMime })
        : new MediaRecorder(stream);
    } catch {
      stream.getTracks().forEach((track) => track.stop());
      alert('Could not start recording');
      return false;
    }

    streamRef.current = stream;
    recorderRef.current = recorder;
    mimeTypeRef.current = supportedMime || recorder.mimeType || 'audio/webm';
    chunksRef.current = [];
    allLevelsRef.current = [];
    autoStoppingRef.current = false;
    startedAtRef.current = Date.now();

    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) {
        chunksRef.current.push(e.data);
      }
    };

    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        const audioCtx = new AudioCtx();
        const source = audioCtx.createMediaStreamSource(stream);
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
        audioCtxRef.current = audioCtx;

        const dataArray = new Uint8Array(analyser.fftSize);
        levelTimerRef.current = setInterval(() => {
          analyser.getByteTimeDomainData(dataArray);
          let maxDistance = 0;
          for (let i = 0; i < dataArray.length; i += 1) {
            const diff = Math.abs(dataArray[i] - 128);
            if (diff > maxDistance) maxDistance = diff;
          }
          const level = Math.min(100, Math.round((maxDistance / 128) * 200));
          allLevelsRef.current.push(level);
          setLevels(allLevelsRef.current.slice(-32));
        }, 100);
      }
    } catch {
      // Fallback gracefully if Web Audio analyser cannot initialize
    }

    secondTimerRef.current = setInterval(() => {
      const elapsed = Math.floor((Date.now() - startedAtRef.current) / 1000);
      setSeconds(Math.min(MAX_RECORD_SECONDS, elapsed));
      if (elapsed >= MAX_RECORD_SECONDS && !autoStoppingRef.current) {
        autoStoppingRef.current = true;
        stop().then((result) => {
          onAutoStopRef.current?.(result);
        });
      }
    }, 250);

    setSeconds(0);
    setLevels([]);
    setIsRecording(true);
    recorder.start(250);
    return true;
  }, [stop]);

  useEffect(() => {
    return () => {
      cancel();
    };
  }, [cancel]);

  return { isRecording, seconds, levels, start, stop, cancel };
};
