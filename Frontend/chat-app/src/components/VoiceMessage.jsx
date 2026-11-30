import { useState, useEffect, useRef } from 'react';
import { Play, Pause } from 'lucide-react';
import { formatDuration, getPlaybackUrl } from '../utils/fileHelpers';
import './VoiceMessage.css';

// Keep only one voice message playing at a time across the chat
let currentlyPlaying = null;

const SPEEDS = [1, 1.5, 2];

// Audio bubble with flat play button, clickable waveform, time, and speed pill
function VoiceMessage({ attachment, isMine }) {
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [speedIndex, setSpeedIndex] = useState(0);
  const [canPlayError, setCanPlayError] = useState(false);

  const audioRef = useRef(null);
  const triedFallbackRef = useRef(false);
  const playingRef = useRef(false);
  const speed = SPEEDS[speedIndex];
  const duration = Math.max(1, Number(attachment?.duration) || 1);

  const primaryUrl = getPlaybackUrl(attachment);
  const rawUrl = attachment?.url || '';

  useEffect(() => {
    playingRef.current = isPlaying;
  }, [isPlaying]);

  // Create and manage one Audio instance per attachment url
  useEffect(() => {
    if (!primaryUrl && !rawUrl) return undefined;

    const audio = new Audio(primaryUrl || rawUrl);
    audio.preload = 'none';
    audioRef.current = audio;
    triedFallbackRef.current = false;

    const handleTimeUpdate = () => {
      setCurrentTime(audio.currentTime || 0);
    };

    const handleEnded = () => {
      audio.currentTime = 0;
      setCurrentTime(0);
      setIsPlaying(false);
      if (currentlyPlaying?.audio === audio) {
        currentlyPlaying = null;
      }
    };

    const handleError = () => {
      if (!triedFallbackRef.current && rawUrl && audio.src !== rawUrl) {
        triedFallbackRef.current = true;
        audio.src = rawUrl;
        if (playingRef.current) {
          audio.play().catch(() => {
            setIsPlaying(false);
            setCanPlayError(true);
          });
        }
        return;
      }
      setIsPlaying(false);
      setCanPlayError(true);
      if (currentlyPlaying?.audio === audio) {
        currentlyPlaying = null;
      }
    };

    audio.addEventListener('timeupdate', handleTimeUpdate);
    audio.addEventListener('ended', handleEnded);
    audio.addEventListener('error', handleError);

    return () => {
      audio.pause();
      audio.removeEventListener('timeupdate', handleTimeUpdate);
      audio.removeEventListener('ended', handleEnded);
      audio.removeEventListener('error', handleError);
      audio.src = '';
      if (currentlyPlaying?.audio === audio) {
        currentlyPlaying = null;
      }
      audioRef.current = null;
    };
  }, [primaryUrl, rawUrl]);

  const togglePlay = async (e) => {
    e.stopPropagation();
    const audio = audioRef.current;
    if (!audio || canPlayError) return;

    if (isPlaying) {
      audio.pause();
      setIsPlaying(false);
      if (currentlyPlaying?.audio === audio) {
        currentlyPlaying = null;
      }
      return;
    }

    if (currentlyPlaying && currentlyPlaying.audio !== audio) {
      currentlyPlaying.pause();
    }

    audio.playbackRate = speed;
    currentlyPlaying = {
      audio,
      pause: () => {
        audio.pause();
        setIsPlaying(false);
      },
    };
    setIsPlaying(true);

    try {
      await audio.play();
    } catch {
      // Wait for error fallback if triggered, otherwise clear playing state
      if (!triedFallbackRef.current) {
        setIsPlaying(false);
        if (currentlyPlaying?.audio === audio) {
          currentlyPlaying = null;
        }
      }
    }
  };

  const handleWaveformClick = (e) => {
    e.stopPropagation();
    const audio = audioRef.current;
    if (!audio || canPlayError) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const targetTime = ratio * duration;
    audio.currentTime = targetTime;
    setCurrentTime(targetTime);
  };

  const handleCycleSpeed = (e) => {
    e.stopPropagation();
    const nextIdx = (speedIndex + 1) % SPEEDS.length;
    setSpeedIndex(nextIdx);
    if (audioRef.current) {
      audioRef.current.playbackRate = SPEEDS[nextIdx];
    }
  };

  const bars =
    Array.isArray(attachment?.waveform) && attachment.waveform.length === 40
      ? attachment.waveform
      : null;

  const progressRatio = Math.min(1, Math.max(0, currentTime / duration));
  const playedCount = Math.floor(progressRatio * 40);

  return (
    <div className={`voice-message ${isMine ? 'is-mine' : 'is-other'}`}>
      <div className="voice-message-row">
        <button
          type="button"
          className="voice-play-btn"
          onClick={togglePlay}
          disabled={canPlayError}
          aria-label={isPlaying ? 'Pause voice message' : 'Play voice message'}
        >
          {isPlaying ? (
            <Pause size={16} strokeWidth={2} fill="currentColor" />
          ) : (
            <Play size={16} strokeWidth={2} fill="currentColor" />
          )}
        </button>

        <div
          className="voice-waveform"
          onClick={handleWaveformClick}
          role="slider"
          aria-label="Audio playback progress"
          aria-valuemin={0}
          aria-valuemax={duration}
          aria-valuenow={Math.round(currentTime)}
        >
          {Array.from({ length: 40 }, (_, idx) => {
            const height = bars
              ? 4 + Math.round((Math.min(100, Math.max(0, bars[idx])) / 100) * 22)
              : 12;
            const isPlayed = idx < playedCount;
            return (
              <span
                key={idx}
                className={`voice-wave-bar ${isPlayed ? 'is-played' : ''}`}
                style={{ height: `${height}px` }}
              />
            );
          })}
        </div>

        <span className={`voice-time-text ${canPlayError ? 'is-error' : ''}`}>
          {canPlayError
            ? "Can't play"
            : isPlaying || currentTime > 0
              ? formatDuration(currentTime)
              : formatDuration(duration)}
        </span>
      </div>

      <div className="voice-speed-row">
        <button
          type="button"
          className="voice-speed-pill"
          onClick={handleCycleSpeed}
          aria-label="Playback speed"
        >
          {speed}x
        </button>
      </div>
    </div>
  );
}

export default VoiceMessage;
