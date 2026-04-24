import axios from 'axios'
import { attachAuthInterceptors } from './authApi'

const client = axios.create({
  baseURL: '/api/v1',
  headers: {
    'Content-Type': 'application/json',
  },
  withCredentials: true,
})

attachAuthInterceptors(client)

export default client
