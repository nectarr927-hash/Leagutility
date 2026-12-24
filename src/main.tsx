import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import { RecordingOverlayWindow } from './components/RecordingOverlay.tsx';
import './index.css';

const isOverlayWindow =
  new URLSearchParams(window.location.search).get('overlay') === '1';

createRoot(document.getElementById('root')!).render(
  isOverlayWindow ? <RecordingOverlayWindow /> : <App />
);
