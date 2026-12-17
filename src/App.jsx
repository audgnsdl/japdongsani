import { Routes, Route } from 'react-router-dom'
import Home from './pages/Home.jsx'
import AudioEditor from './pages/AudioEditor.jsx'
import ImageResizer from './pages/ImageResizer.jsx'

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Home />} />
      <Route path="/tools/audio-editor" element={<AudioEditor />} />
      <Route path="/tools/image-resizer" element={<ImageResizer />} />
    </Routes>
  )
}
